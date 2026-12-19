import { describe, it, expect, afterEach, vi } from "vitest";
import { sql, eq, and, inArray, TransactionRollbackError } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, accountBalanceHistory, transactions } from "@/drizzle/schema";
import {
  BalanceRebuildLockTimeoutError,
  REBUILD_LOCK_NAMESPACE,
  REBUILD_LOCK_TIMEOUT,
  lockAccountBalance,
  rebuildAccountBalance,
  rebuildAccountBalances,
} from "@/lib/queries/rebuild-balance";
import { reportError } from "@/lib/report";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

/**
 * The balance-rebuild lock (Issue #463). Every test here sets up an
 * interleaving deterministically: one gate says the first transaction holds
 * the lock, another holds it open, and waitForBlockedSessions() proves the
 * second is actually blocked before it is released. Nothing depends on a sleep
 * being long enough.
 */

const createdAccountIds: number[] = [];

async function createAccount(name: string): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId: 1 })
    .returning({ accountId: accounts.accountId });
  createdAccountIds.push(row.accountId);
  return row.accountId;
}

const insertRow = (accountId: number, amount: string) => ({
  transactionDescription: "Rebuild lock test",
  transactionDate: "2020-03-01",
  accountId,
  amount,
  transactionTypeId: 1,
  transactionCategoryId: 1,
});

// waitForBlockedSessions() counts sessions blocked on any lock, not only the
// rebuild lock. That matters for the race test: with the lock removed, the
// second writer still blocks (on the first one's uncommitted balance rows),
// and the test then shows what the lock prevents, a silently wrong balance,
// rather than failing on its own setup.

/** How many sessions are waiting on a rebuild lock specifically. */
async function rebuildLockWaiters(): Promise<number> {
  const result = await db.execute<{ waiting: number }>(sql`
    SELECT count(*)::int AS waiting FROM pg_locks
    WHERE locktype = 'advisory' AND classid = ${REBUILD_LOCK_NAMESPACE} AND NOT granted
  `);
  return result.rows[0].waiting;
}

async function cumulativeOn(accountId: number, date: string): Promise<string | undefined> {
  const [row] = await db
    .select({ cumulative: accountBalanceHistory.cumulativeBalance })
    .from(accountBalanceHistory)
    .where(and(eq(accountBalanceHistory.accountId, accountId), eq(accountBalanceHistory.balanceDate, date)));
  return row?.cumulative;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (createdAccountIds.length === 0) return;
  await db.delete(transactions).where(inArray(transactions.accountId, createdAccountIds));
  await db.delete(accountBalanceHistory).where(inArray(accountBalanceHistory.accountId, createdAccountIds));
  await db.delete(accounts).where(inArray(accounts.accountId, createdAccountIds));
  createdAccountIds.length = 0;
});

describe("rebuild lock (Issue #463)", () => {
  it("serializes two concurrent rebuilds of one account, so both writers' rows count", async () => {
    const accountId = await createAccount("Rebuild lock: race");
    const holdFirst = gate();
    const firstRebuilt = gate();

    // A inserts +100 and rebuilds, then holds its transaction open.
    const first = db.transaction(async (tx) => {
      await tx.insert(transactions).values(insertRow(accountId, "100.00"));
      await rebuildAccountBalance(tx, accountId);
      firstRebuilt.open();
      await holdFirst.wait;
    });
    await firstRebuilt.wait;

    // B inserts +50 and rebuilds while A is uncommitted. Without the lock its
    // rebuild would sum from a snapshot without A's row, then overwrite A's
    // totals once A committed: a balance of 50, with no error anywhere.
    const second = db.transaction(async (tx) => {
      await tx.insert(transactions).values(insertRow(accountId, "50.00"));
      await rebuildAccountBalance(tx, accountId);
    });
    let lockWaiters: number;
    try {
      await waitForBlockedSessions(1);
      lockWaiters = await rebuildLockWaiters();
    } finally {
      holdFirst.open();
      await Promise.allSettled([first, second]);
    }
    await Promise.all([first, second]);

    const today = (await db.execute<{ d: string }>(sql`SELECT CURRENT_DATE::text AS d`)).rows[0].d;
    expect(await cumulativeOn(accountId, today)).toBe("150.00");
    // …because B waited on the rebuild lock before it summed anything.
    expect(lockWaiters!).toBe(1);
  });

  it("times out loudly when the lock is held, and writes nothing", async () => {
    const accountId = await createAccount("Rebuild lock: timeout");
    const holdFirst = gate();
    const holderLocked = gate();

    const holder = db.transaction(async (tx) => {
      await lockAccountBalance(tx, accountId);
      holderLocked.open();
      await holdFirst.wait;
    });
    await holderLocked.wait;

    const blocked = db.transaction(async (tx) => {
      await tx.insert(transactions).values(insertRow(accountId, "75.00"));
      await rebuildAccountBalance(tx, accountId, { lockTimeout: "300ms" });
    });

    const error = await blocked
      .then(
        () => null,
        (e: unknown) => e
      )
      .finally(() => holdFirst.open());
    await holder;

    expect(error).toBeInstanceOf(BalanceRebuildLockTimeoutError);
    expect(error).toMatchObject({ code: "55P03", accountId, timeout: "300ms" });
    expect((error as Error).message).toMatch(/Nothing was written/);
    // The driver's own error is kept as the cause, with its SQLSTATE.
    expect((error as Error).cause).toMatchObject({ code: "55P03" });

    // The insert rolled back with the rest of the transaction.
    const rows = await db.select().from(transactions).where(eq(transactions.accountId, accountId));
    expect(rows).toHaveLength(0);
  });

  it("is reported with its SQLSTATE, not swallowed", async () => {
    const accountId = await createAccount("Rebuild lock: report");
    const holdFirst = gate();
    const holderLocked = gate();
    const holder = db.transaction(async (tx) => {
      await lockAccountBalance(tx, accountId);
      holderLocked.open();
      await holdFirst.wait;
    });
    await holderLocked.wait;

    const error = await db
      .transaction((tx) => rebuildAccountBalance(tx, accountId, { lockTimeout: "200ms" }))
      .then(
        () => null,
        (e: unknown) => e
      )
      .finally(() => holdFirst.open());
    await holder;

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    reportError(error, { action: "submitTransaction" });
    const record = JSON.parse(consoleError.mock.calls[0][0] as string);
    expect(record.err).toMatchObject({ name: "BalanceRebuildLockTimeoutError", code: "55P03" });
    expect(record.err.cause).toMatchObject({ code: "55P03" });
  });

  it("restores lock_timeout after taking the lock", async () => {
    const accountId = await createAccount("Rebuild lock: restore");
    const after = await db.transaction(async (tx) => {
      await lockAccountBalance(tx, accountId, { lockTimeout: "123ms" });
      return (await tx.execute<{ t: string }>(sql`SELECT current_setting('lock_timeout') AS t`)).rows[0].t;
    });
    const sessionDefault = (await db.execute<{ t: string }>(sql`SELECT current_setting('lock_timeout') AS t`)).rows[0].t;
    expect(after).toBe(sessionDefault);
  });

  it("takes several accounts' locks in ascending order, so crossed writers can't deadlock", async () => {
    const low = await createAccount("Rebuild lock: low");
    const high = await createAccount("Rebuild lock: high");
    expect(low).toBeLessThan(high);
    const holdFirst = gate();
    const firstHasLow = gate();

    // A takes `low` and waits; later it will want `high`.
    const first = db.transaction(async (tx) => {
      await lockAccountBalance(tx, low);
      firstHasLow.open();
      await holdFirst.wait;
      await lockAccountBalance(tx, high);
    });
    await firstHasLow.wait;

    // B asks for [high, low]. Sorted, it waits on `low` first and holds nothing
    // on `high`, so A can still take `high`. Unsorted, B would hold `high` while
    // waiting on `low`, and A then waiting on `high` would deadlock (40P01).
    const second = db.transaction((tx) => rebuildAccountBalances(tx, [high, low, null, high]));
    try {
      await waitForBlockedSessions(1);
    } finally {
      holdFirst.open();
    }
    await expect(Promise.all([first, second])).resolves.toBeDefined();
  });
});

/**
 * Holds `pg_advisory_xact_lock(REBUILD_LOCK_NAMESPACE, accountId)` in a
 * transaction of its own until `release()`. Taken by hand rather than through
 * lockAccountBalance(), so a test that fails when the function's namespace
 * drifts from REBUILD_LOCK_NAMESPACE says so in one place.
 */
async function holdRebuildLock(accountId: number): Promise<{ release: () => Promise<void> }> {
  const hold = gate();
  const locked = gate();
  const holder = db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${REBUILD_LOCK_NAMESPACE}::integer, ${accountId}::integer)`);
    locked.open();
    await hold.wait;
  });
  // A holder that fails before it takes the lock rejects here, rather than
  // leaving the test waiting on `locked` until Vitest's timeout.
  await Promise.race([locked.wait, holder]);
  return {
    release: async () => {
      hold.open();
      await holder;
    },
  };
}

// Async, so each call starts at once: a drizzle query is lazy, and runs only
// when something awaits it, so a bare db.execute() left pending to block would
// never reach the database.
async function callRebuild(accountId: number): Promise<void> {
  await db.execute(sql`SELECT rebuild_account_balance(${accountId}::integer)`);
}

async function callRebuildAll(): Promise<void> {
  await db.execute(sql`CALL rebuild_all_account_balances()`);
}

describe("rebuild_account_balance's lock (Issue #394)", () => {
  it("waits while another transaction holds the account's rebuild lock", async () => {
    const accountId = await createAccount("Rebuild function lock: waits");
    const holder = await holdRebuildLock(accountId);

    const rebuilt = callRebuild(accountId);
    let lockWaiters: number;
    try {
      await waitForBlockedSessions(1);
      lockWaiters = await rebuildLockWaiters();
    } finally {
      await holder.release();
    }

    await expect(rebuilt).resolves.toBeUndefined();
    expect(lockWaiters!).toBe(1);
  });

  it("fails with 55P03 when its lock_timeout passes", async () => {
    const accountId = await createAccount("Rebuild function lock: timeout");
    const holder = await holdRebuildLock(accountId);

    // The function's own SET lock_timeout replaces a caller's for the call, so
    // shortening it means altering the function. Inside this transaction only:
    // other sessions keep the committed 15 seconds, and the transaction always
    // rolls back, even when the call wrongly succeeds, so a failing run can't
    // leave Finances_Test with the short timeout.
    let error: unknown = null;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`ALTER FUNCTION rebuild_account_balance(integer) SET lock_timeout = '200ms'`);
        try {
          await tx.execute(sql`SELECT rebuild_account_balance(${accountId}::integer)`);
        } catch (e) {
          error = e;
        }
        tx.rollback();
      });
    } catch (e) {
      if (!(e instanceof TransactionRollbackError)) throw e;
    } finally {
      await holder.release();
    }

    expect(error).toMatchObject({ cause: { code: "55P03" } });
  });

  it("bounds its wait by REBUILD_LOCK_TIMEOUT, the app's own timeout", async () => {
    const result = await db.execute<{ proconfig: string[] }>(sql`
      SELECT proconfig FROM pg_proc WHERE oid = 'rebuild_account_balance(integer)'::regprocedure
    `);
    expect(result.rows[0].proconfig).toContain(`lock_timeout=${REBUILD_LOCK_TIMEOUT}`);
  });
});

describe("rebuild_all_account_balances's locking (Issues #394, #465)", () => {
  it("waits for a save in flight, so the save counts in its account's balance", async () => {
    const accountId = await createAccount("Rebuild all lock: save in flight");
    await db.insert(transactions).values({ ...insertRow(accountId, "50.00"), transactionDate: "2020-02-01" });
    await db.transaction((tx) => rebuildAccountBalance(tx, accountId));
    const holdSave = gate();
    const saveRebuilt = gate();

    // A save adds +100 and rebuilds, then holds its transaction open.
    const save = db.transaction(async (tx) => {
      await tx.insert(transactions).values(insertRow(accountId, "100.00"));
      await rebuildAccountBalance(tx, accountId);
      saveRebuilt.open();
      await holdSave.wait;
    });
    await saveRebuilt.wait;

    // The lockWaiters check below is what guards #465 here, not the balance.
    // Without the lock the balance would still come out right: the function's
    // DELETE waits on the save's balance rows, and its INSERT takes a fresh
    // snapshot that sees the save's row. Only the old single-statement upsert
    // summed from a stale snapshot and overwrote the save's rows with 50.
    const run = callRebuildAll();
    let lockWaiters: number;
    try {
      await waitForBlockedSessions(1);
      lockWaiters = await rebuildLockWaiters();
    } finally {
      holdSave.open();
      await Promise.allSettled([save, run]);
    }
    await Promise.all([save, run]);

    const today = (await db.execute<{ d: string }>(sql`SELECT CURRENT_DATE::text AS d`)).rows[0].d;
    expect(await cumulativeOn(accountId, today)).toBe("150.00");
    expect(lockWaiters!).toBe(1);
  });

  it("takes accounts in ascending id order, the order rebuildAccountBalances() locks in", async () => {
    const low = await createAccount("Rebuild all lock: first");
    const high = await createAccount("Rebuild all lock: later");
    expect(low).toBeLessThan(high);
    // `high` has a transaction and no history yet, so its rows show whether the
    // run has reached it.
    await db.insert(transactions).values(insertRow(high, "30.00"));
    const holder = await holdRebuildLock(low);

    const run = callRebuildAll();
    let highRowsWhileBlocked: number;
    try {
      await waitForBlockedSessions(1);
      highRowsWhileBlocked = (
        await db.select().from(accountBalanceHistory).where(eq(accountBalanceHistory.accountId, high))
      ).length;
    } finally {
      await holder.release();
      await Promise.allSettled([run]);
    }

    await expect(run).resolves.toBeUndefined();
    // Blocked on `low`, an ascending run hasn't reached `high`; a descending one
    // would already have rebuilt and committed it.
    expect(highRowsWhileBlocked!).toBe(0);
    const today = (await db.execute<{ d: string }>(sql`SELECT CURRENT_DATE::text AS d`)).rows[0].d;
    expect(await cumulativeOn(high, today)).toBe("30.00");
  });

  it("commits each account as it goes, so a save to one it has passed doesn't wait for the rest", async () => {
    const low = await createAccount("Rebuild all lock: passed");
    const high = await createAccount("Rebuild all lock: held");
    expect(low).toBeLessThan(high);
    const holder = await holdRebuildLock(high);

    const run = callRebuildAll();
    let waitersAfterSave: number;
    try {
      // The run takes accounts in ascending id order, so blocked on `high` it
      // has already rebuilt `low`. Had it run in one transaction, it would
      // still hold `low`'s lock, and this save would time out.
      await waitForBlockedSessions(1);
      await db.transaction(async (tx) => {
        await tx.insert(transactions).values(insertRow(low, "20.00"));
        await rebuildAccountBalance(tx, low, { lockTimeout: "2s" });
      });
      waitersAfterSave = await rebuildLockWaiters();
    } finally {
      await holder.release();
      await Promise.allSettled([run]);
    }

    await expect(run).resolves.toBeUndefined();
    // The save committed while the run was still waiting on `high`.
    expect(waitersAfterSave!).toBe(1);
  });
});
