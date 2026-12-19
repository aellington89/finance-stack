import { describe, it, expect, afterEach } from "vitest";
import { sql, eq, asc, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, accountBalanceHistory, transactions } from "@/drizzle/schema";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

/**
 * rebuild_account_balance(integer) and rebuild_all_account_balances(), the
 * one copy of the balance-history rebuild (Issue #394). The function replaces
 * an account's history with the rows its transactions derive, rather than
 * upserting over it. Its lock is tested in rebuild-balance-lock.test.ts.
 *
 * Dates count back from Postgres's CURRENT_DATE, which the function rebuilds
 * up to, not from the test process's clock (CLAUDE.md).
 */

const createdAccountIds: number[] = [];

async function createAccount(
  name: string,
  dates: { openedDate?: string; closedDate?: string } = {}
): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId: 1, ...dates })
    .returning({ accountId: accounts.accountId });
  createdAccountIds.push(row.accountId);
  return row.accountId;
}

/** Postgres's CURRENT_DATE minus `days`, as YYYY-MM-DD. */
async function daysAgo(days: number): Promise<string> {
  const result = await db.execute<{ d: string }>(sql`SELECT (CURRENT_DATE - ${days}::integer)::text AS d`);
  return result.rows[0].d;
}

async function addTransaction(accountId: number, date: string, amount: string): Promise<void> {
  await db.insert(transactions).values({
    transactionDescription: "Rebuild function test",
    transactionDate: date,
    accountId,
    amount,
    transactionTypeId: 1,
    transactionCategoryId: 1,
  });
}

async function addHistoryRow(accountId: number, date: string, cumulative: string): Promise<void> {
  await db.insert(accountBalanceHistory).values({
    accountId,
    balanceDate: date,
    dailyBalance: "0.00",
    cumulativeBalance: cumulative,
  });
}

async function rebuild(accountId: number): Promise<void> {
  await db.execute(sql`SELECT rebuild_account_balance(${accountId}::integer)`);
}

async function historyOf(accountId: number): Promise<[string, string, string][]> {
  const rows = await db
    .select()
    .from(accountBalanceHistory)
    .where(eq(accountBalanceHistory.accountId, accountId))
    .orderBy(asc(accountBalanceHistory.balanceDate));
  return rows.map((r) => [r.balanceDate, r.dailyBalance, r.cumulativeBalance]);
}

afterEach(async () => {
  if (createdAccountIds.length === 0) return;
  await db.delete(transactions).where(inArray(transactions.accountId, createdAccountIds));
  await db.delete(accountBalanceHistory).where(inArray(accountBalanceHistory.accountId, createdAccountIds));
  await db.delete(accounts).where(inArray(accounts.accountId, createdAccountIds));
  createdAccountIds.length = 0;
});

describe("rebuild_account_balance (Issue #394)", () => {
  it("writes every day from the first transaction to today, with daily and running totals", async () => {
    const accountId = await createAccount("Rebuild function: typical");
    const [d5, d3, d1] = [await daysAgo(5), await daysAgo(3), await daysAgo(1)];
    await addTransaction(accountId, d5, "100.00");
    await addTransaction(accountId, d3, "20.00");
    await addTransaction(accountId, d3, "-5.00");
    await addTransaction(accountId, d1, "-40.00");

    await rebuild(accountId);

    expect(await historyOf(accountId)).toEqual([
      [d5, "100.00", "100.00"],
      [await daysAgo(4), "0.00", "100.00"],
      [d3, "15.00", "115.00"],
      [await daysAgo(2), "0.00", "115.00"],
      [d1, "-40.00", "75.00"],
      [await daysAgo(0), "0.00", "75.00"],
    ]);
  });

  it("removes a row dated before the account's earliest transaction", async () => {
    const accountId = await createAccount("Rebuild function: stale row");
    // Left behind by a transaction that has since moved later, or to another
    // account: an upsert would keep it, with its old balance.
    await addHistoryRow(accountId, await daysAgo(10), "999.00");
    await addTransaction(accountId, await daysAgo(1), "10.00");

    await rebuild(accountId);

    expect(await historyOf(accountId)).toEqual([
      [await daysAgo(1), "10.00", "10.00"],
      [await daysAgo(0), "0.00", "10.00"],
    ]);
  });

  it("leaves an account with no transactions no rows", async () => {
    const accountId = await createAccount("Rebuild function: emptied");
    await addTransaction(accountId, await daysAgo(2), "30.00");
    await rebuild(accountId);
    expect(await historyOf(accountId)).toHaveLength(3);

    await db.delete(transactions).where(eq(transactions.accountId, accountId));
    await rebuild(accountId);

    expect(await historyOf(accountId)).toEqual([]);
  });

  it("stops a closed account the day before its closed_date, removing any row from then on", async () => {
    const accountId = await createAccount("Rebuild function: closed", { closedDate: await daysAgo(2) });
    await addTransaction(accountId, await daysAgo(5), "50.00");
    await addHistoryRow(accountId, await daysAgo(2), "50.00");
    await addHistoryRow(accountId, await daysAgo(1), "50.00");
    await addHistoryRow(accountId, await daysAgo(0), "50.00");

    await rebuild(accountId);

    expect(await historyOf(accountId)).toEqual([
      [await daysAgo(5), "50.00", "50.00"],
      [await daysAgo(4), "0.00", "50.00"],
      [await daysAgo(3), "0.00", "50.00"],
    ]);
  });

  it("starts no earlier than the account's opened_date", async () => {
    const accountId = await createAccount("Rebuild function: opened", { openedDate: await daysAgo(3) });
    await addTransaction(accountId, await daysAgo(5), "30.00");
    await addTransaction(accountId, await daysAgo(2), "10.00");

    await rebuild(accountId);

    const dates = (await historyOf(accountId)).map(([date]) => date);
    expect(dates).toEqual([await daysAgo(3), await daysAgo(2), await daysAgo(1), await daysAgo(0)]);
  });

  it("does nothing, and raises nothing, for an account that doesn't exist", async () => {
    const missing = (
      await db.execute<{ id: number }>(sql`SELECT COALESCE(MAX(account_id), 0) + 1000 AS id FROM accounts`)
    ).rows[0].id;

    await expect(rebuild(missing)).resolves.toBeUndefined();
    expect(await historyOf(missing)).toEqual([]);
  });

  it("still succeeds when a carry-forward writes today's row between its delete and its insert", async () => {
    const accountId = await createAccount("Rebuild function: carry-forward race");
    await addTransaction(accountId, await daysAgo(1), "25.00");
    const today = await daysAgo(0);
    const holdCarryForward = gate();
    const carryForwardWritten = gate();

    // The row ensureTodayBalances() writes, held uncommitted. ensureTodayBalances
    // itself runs outside a transaction, so it can't be held open; this is its
    // INSERT for this account. The rebuild's DELETE can't see the row, so its
    // INSERT is the statement that meets it, and waits for it to commit.
    const carryForward = db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO account_balance_history (account_id, balance_date, daily_balance, cumulative_balance)
        VALUES (${accountId}, ${today}::date, 0, 0)
        ON CONFLICT (account_id, balance_date) DO NOTHING
      `);
      carryForwardWritten.open();
      await holdCarryForward.wait;
    });
    await carryForwardWritten.wait;

    const rebuilt = rebuild(accountId);
    try {
      await waitForBlockedSessions(1);
    } finally {
      holdCarryForward.open();
      await Promise.allSettled([carryForward, rebuilt]);
    }

    // Without ON CONFLICT DO UPDATE the rebuild's INSERT fails with 23505.
    await expect(rebuilt).resolves.toBeUndefined();
    expect(await historyOf(accountId)).toEqual([
      [await daysAgo(1), "25.00", "25.00"],
      [today, "0.00", "25.00"],
    ]);
  });
});

describe("rebuild_all_account_balances (Issue #394)", () => {
  /** The whole table, as one fingerprint: row count and a digest of every row in order. */
  async function tableFingerprint(): Promise<{ rows: number; digest: string }> {
    const result = await db.execute<{ rows: number; digest: string }>(sql`
      SELECT count(*)::int AS rows,
             md5(COALESCE(string_agg(
               account_id || '|' || balance_date || '|' || daily_balance || '|' || cumulative_balance,
               ',' ORDER BY account_id, balance_date), '')) AS digest
      FROM account_balance_history
    `);
    return result.rows[0];
  }

  it("rebuilds every account, and a second run changes nothing", async () => {
    const accountId = await createAccount("Rebuild all: no history yet");
    await addTransaction(accountId, await daysAgo(2), "12.00");
    expect(await historyOf(accountId)).toEqual([]);

    await db.execute(sql`CALL rebuild_all_account_balances()`);

    expect(await historyOf(accountId)).toEqual([
      [await daysAgo(2), "12.00", "12.00"],
      [await daysAgo(1), "0.00", "12.00"],
      [await daysAgo(0), "0.00", "12.00"],
    ]);

    // Every account that is open today, and has a transaction up to today, has
    // rows: the function's window runs from that transaction to today, clipped
    // to opened_date and closed_date, so today is always in it.
    const missed = await db.execute<{ account_id: number }>(sql`
      SELECT a.account_id FROM accounts a
      WHERE NOT EXISTS (SELECT 1 FROM account_balance_history h WHERE h.account_id = a.account_id)
        AND (a.opened_date IS NULL OR a.opened_date <= CURRENT_DATE)
        AND (a.closed_date IS NULL OR a.closed_date > CURRENT_DATE)
        AND EXISTS (
          SELECT 1 FROM transactions t
          WHERE t.account_id = a.account_id AND t.transaction_date <= CURRENT_DATE
        )
    `);
    expect(missed.rows).toEqual([]);

    const first = await tableFingerprint();
    await db.execute(sql`CALL rebuild_all_account_balances()`);
    expect(await tableFingerprint()).toEqual(first);
  });
});
