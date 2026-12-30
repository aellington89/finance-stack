import { describe, it, expect, afterEach } from "vitest";
import { db } from "@/lib/db";
import { accounts, accountBalanceHistory, transactions } from "@/drizzle/schema";
import { eq, and, asc } from "drizzle-orm";
import { ensureTodayBalances, rebuildAccountBalance } from "@/lib/queries/rebuild-balance";

const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);

// Track account IDs created during tests so we can clean them up
const createdAccountIds: number[] = [];

afterEach(async () => {
  for (const id of createdAccountIds) {
    await db.delete(transactions).where(eq(transactions.accountId, id));
    await db.delete(accountBalanceHistory).where(eq(accountBalanceHistory.accountId, id));
    await db.delete(accounts).where(eq(accounts.accountId, id));
  }
  createdAccountIds.length = 0;
});

describe("ensureTodayBalances", () => {
  it("creates a carry-forward row for today when none exists", async () => {
    // Create an open account with a historical balance row
    const [account] = await db
      .insert(accounts)
      .values({ accountName: "Carry Forward Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    await db.insert(accountBalanceHistory).values({
      accountId: account.accountId,
      balanceDate: yesterday,
      dailyBalance: "100.00",
      cumulativeBalance: "500.00",
    });

    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, account.accountId),
          eq(accountBalanceHistory.balanceDate, today)
        )
      );

    expect(rows).toHaveLength(1);
    expect(rows[0].dailyBalance).toBe("0.00");
    expect(rows[0].cumulativeBalance).toBe("500.00");
  });

  it("is idempotent — calling twice does not duplicate or overwrite rows", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: "Idempotent Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    await db.insert(accountBalanceHistory).values({
      accountId: account.accountId,
      balanceDate: yesterday,
      dailyBalance: "50.00",
      cumulativeBalance: "200.00",
    });

    await ensureTodayBalances();
    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, account.accountId),
          eq(accountBalanceHistory.balanceDate, today)
        )
      );

    expect(rows).toHaveLength(1);
    expect(rows[0].cumulativeBalance).toBe("200.00");
  });

  it("does not overwrite an existing row for today", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: "Existing Row Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    // Simulate a row created by rebuildAccountBalance (from a transaction today)
    await db.insert(accountBalanceHistory).values({
      accountId: account.accountId,
      balanceDate: today,
      dailyBalance: "75.00",
      cumulativeBalance: "1000.00",
    });

    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, account.accountId),
          eq(accountBalanceHistory.balanceDate, today)
        )
      );

    expect(rows).toHaveLength(1);
    expect(rows[0].dailyBalance).toBe("75.00");
    expect(rows[0].cumulativeBalance).toBe("1000.00");
  });

  it("skips closed accounts", async () => {
    const [account] = await db
      .insert(accounts)
      .values({
        accountName: "Closed Account Test",
        accountTypeId: 1,
        closedDate: yesterday,
      })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    await db.insert(accountBalanceHistory).values({
      accountId: account.accountId,
      balanceDate: yesterday,
      dailyBalance: "10.00",
      cumulativeBalance: "300.00",
    });

    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, account.accountId),
          eq(accountBalanceHistory.balanceDate, today)
        )
      );

    expect(rows).toHaveLength(0);
  });

  it("fills intermediate gap dates between last balance and today", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: "Gap Fill Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    await db.insert(accountBalanceHistory).values({
      accountId: account.accountId,
      balanceDate: threeDaysAgo,
      dailyBalance: "25.00",
      cumulativeBalance: "750.00",
    });

    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, account.accountId));

    rows.sort((a, b) => a.balanceDate.localeCompare(b.balanceDate));

    expect(rows).toHaveLength(4);
    expect(rows[0].balanceDate).toBe(threeDaysAgo);
    expect(rows[1].balanceDate).toBe(twoDaysAgo);
    expect(rows[2].balanceDate).toBe(yesterday);
    expect(rows[3].balanceDate).toBe(today);

    for (const row of rows.slice(1)) {
      expect(row.dailyBalance).toBe("0.00");
      expect(row.cumulativeBalance).toBe("750.00");
    }
  });

  it("does not overwrite rows created by rebuildAccountBalance for intermediate dates", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: "No Overwrite Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    await db.insert(accountBalanceHistory).values([
      {
        accountId: account.accountId,
        balanceDate: twoDaysAgo,
        dailyBalance: "40.00",
        cumulativeBalance: "400.00",
      },
      {
        accountId: account.accountId,
        balanceDate: yesterday,
        dailyBalance: "60.00",
        cumulativeBalance: "460.00",
      },
    ]);

    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, account.accountId));

    rows.sort((a, b) => a.balanceDate.localeCompare(b.balanceDate));

    expect(rows).toHaveLength(3);

    expect(rows[1].balanceDate).toBe(yesterday);
    expect(rows[1].dailyBalance).toBe("60.00");
    expect(rows[1].cumulativeBalance).toBe("460.00");

    expect(rows[2].balanceDate).toBe(today);
    expect(rows[2].dailyBalance).toBe("0.00");
    expect(rows[2].cumulativeBalance).toBe("460.00");
  });

  it("defaults to 0 cumulative balance for accounts with no history", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: "No History Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);

    await ensureTodayBalances();

    const rows = await db
      .select()
      .from(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, account.accountId),
          eq(accountBalanceHistory.balanceDate, today)
        )
      );

    expect(rows).toHaveLength(1);
    expect(rows[0].dailyBalance).toBe("0.00");
    expect(rows[0].cumulativeBalance).toBe("0.00");
  });

  // Issue #641: an account is open until its closed date, not until one is saved.
  describe("with a closed date", () => {
    async function historyAfterCarryForward(closedDate: string, lastBalance?: string) {
      const [{ accountId }] = await db
        .insert(accounts)
        .values({ accountName: `Closing ${closedDate} Test`, accountTypeId: 1, closedDate })
        .returning({ accountId: accounts.accountId });
      createdAccountIds.push(accountId);
      if (lastBalance) {
        await db.insert(accountBalanceHistory).values({
          accountId,
          balanceDate: threeDaysAgo,
          dailyBalance: "25.00",
          cumulativeBalance: lastBalance,
        });
      }

      await ensureTodayBalances();

      const rows = await db
        .select()
        .from(accountBalanceHistory)
        .where(eq(accountBalanceHistory.accountId, accountId))
        .orderBy(asc(accountBalanceHistory.balanceDate));
      return rows.map((r) => [r.balanceDate, r.dailyBalance, r.cumulativeBalance]);
    }

    it("carries an account that closes tomorrow forward through today", async () => {
      expect(await historyAfterCarryForward(tomorrow, "750.00")).toEqual([
        [threeDaysAgo, "25.00", "750.00"],
        [twoDaysAgo, "0.00", "750.00"],
        [yesterday, "0.00", "750.00"],
        [today, "0.00", "750.00"],
      ]);
    });

    it("gives an account that closes tomorrow its first row", async () => {
      expect(await historyAfterCarryForward(tomorrow)).toEqual([[today, "0.00", "0.00"]]);
    });

    it("adds nothing to an account that closed today, even with a gap", async () => {
      expect(await historyAfterCarryForward(today, "750.00")).toEqual([
        [threeDaysAgo, "25.00", "750.00"],
      ]);
    });
  });
});

// Issue #394: rebuildAccountBalance goes through rebuild_account_balance(),
// which replaces the account's history rather than upserting over it. The
// function's own semantics are in rebuild-balance-function.test.ts; these
// show the app's rebuild is that function, not a copy of the old statement.
describe("rebuildAccountBalance (Issue #394)", () => {
  async function accountWithStaleRow(name: string): Promise<number> {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: name, accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(account.accountId);
    await db.insert(accountBalanceHistory).values({
      accountId: account.accountId,
      balanceDate: "2024-03-10",
      dailyBalance: "999.00",
      cumulativeBalance: "999.00",
    });
    return account.accountId;
  }

  function historyOf(accountId: number) {
    return db
      .select({ balanceDate: accountBalanceHistory.balanceDate })
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, accountId))
      .orderBy(asc(accountBalanceHistory.balanceDate));
  }

  it("removes a row dated before the account's earliest transaction", async () => {
    const accountId = await accountWithStaleRow("Stale Row Rebuild Test");
    await db.insert(transactions).values({
      transactionDescription: "Rebuild seed",
      transactionDate: "2024-03-15",
      accountId,
      amount: "100.00",
      transactionTypeId: 1,
      transactionCategoryId: 1,
    });

    await db.transaction((tx) => rebuildAccountBalance(tx, accountId));

    const rows = await historyOf(accountId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].balanceDate).toBe("2024-03-15");
  });

  it("leaves an account with no transactions no rows", async () => {
    const accountId = await accountWithStaleRow("Empty Account Rebuild Test");

    await db.transaction((tx) => rebuildAccountBalance(tx, accountId));

    expect(await historyOf(accountId)).toEqual([]);
  });
});
