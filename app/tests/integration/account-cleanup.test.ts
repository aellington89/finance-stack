import { describe, it, expect, afterEach } from "vitest";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalanceHistory, accounts, auditLog, recurringTransactions, transactions } from "@/drizzle/schema";
import { ensureTodayBalances } from "@/lib/queries/rebuild-balance";
import { deleteTestAccountAuditRows, deleteTestAccounts } from "./account-cleanup";
import { maxAuditId } from "./audit-watermark";
import { gate, waitForBlockedSessions } from "./blocked-sessions";

// Issue #539: the cleanup every suite that creates accounts shares.

const everyAccountId: number[] = [];

async function createAccount(): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: "Account Cleanup Test", accountTypeId: 1 })
    .returning({ accountId: accounts.accountId });
  everyAccountId.push(row.accountId);
  return row.accountId;
}

const accountsLeft = (ids: number[]) =>
  db.select({ accountId: accounts.accountId }).from(accounts).where(inArray(accounts.accountId, ids));

const historyOf = (accountId: number) =>
  db
    .select({ balanceDate: accountBalanceHistory.balanceDate })
    .from(accountBalanceHistory)
    .where(eq(accountBalanceHistory.accountId, accountId));

afterEach(async () => {
  const ids = everyAccountId.splice(0);
  await db.delete(recurringTransactions).where(inArray(recurringTransactions.accountId, ids));
  await deleteTestAccounts(ids);
});

describe("deleteTestAccounts", () => {
  it("deletes an account that gained a balance row for today after its setup", async () => {
    const accountId = await createAccount();
    await ensureTodayBalances();
    // Present first, so the delete proves something.
    expect(await historyOf(accountId)).toHaveLength(1);

    await deleteTestAccounts([accountId]);

    expect(await accountsLeft([accountId])).toEqual([]);
    expect(await historyOf(accountId)).toEqual([]);
  });

  // The one test for the account lock: without it, the history delete can't see
  // the uncommitted row, and the account delete then fails the foreign key.
  it("waits for a balance row another session has inserted but not committed", async () => {
    const accountId = await createAccount();
    const release = gate();
    const inserted = gate();
    const session = db.transaction(async (tx) => {
      try {
        await tx.insert(accountBalanceHistory).values({
          accountId,
          // Not today's: another process may have written that row already.
          balanceDate: sql`CURRENT_DATE - 1`,
          dailyBalance: "0",
          cumulativeBalance: "0",
        });
      } finally {
        inserted.open();
      }
      await release.wait;
    });
    session.catch(() => {});
    await inserted.wait;

    const cleanup = deleteTestAccounts([accountId]);
    cleanup.catch(() => {});
    try {
      await waitForBlockedSessions(1);
    } finally {
      release.open();
    }

    await session;
    await cleanup;
    expect(await accountsLeft([accountId])).toEqual([]);
  });

  it("deletes the transactions that name the account on either side", async () => {
    const accountId = await createAccount();
    const relatedId = await createAccount();
    const ids = await db
      .insert(transactions)
      .values(
        [
          { accountId, relatedAccountId: relatedId },
          { accountId: relatedId, relatedAccountId: accountId },
        ].map((sides) => ({
          ...sides,
          transactionDescription: "cleanup probe",
          transactionDate: "2020-03-17",
          amount: "-1.00",
          transactionTypeId: 1,
          transactionCategoryId: 6,
        }))
      )
      .returning({ id: transactions.transactionId });

    await deleteTestAccounts([relatedId]);

    expect(await accountsLeft([accountId, relatedId])).toEqual([{ accountId }]);
    const left = await db
      .select({ id: transactions.transactionId })
      .from(transactions)
      .where(inArray(transactions.transactionId, ids.map((row) => row.id)));
    expect(left).toEqual([]);
  });

  it("empties the list and deletes the other accounts when one can't be deleted", async () => {
    const createdAccountIds = [await createAccount(), await createAccount()];
    const [stuck, other] = createdAccountIds;
    // The template's foreign key is ON DELETE RESTRICT.
    await db.insert(recurringTransactions).values({
      transactionDescription: "cleanup probe",
      amount: "-1.00",
      accountId: stuck,
      transactionTypeId: 1,
      transactionCategoryId: 6,
      cadence: "monthly",
      anchorDate: "2031-01-01",
      nextRunDate: "2031-01-01",
    });

    await expect(deleteTestAccounts(createdAccountIds)).rejects.toMatchObject({
      cause: { constraint: "recurring_transactions_account_id_fkey" },
    });
    expect(createdAccountIds).toEqual([]);
    expect(await accountsLeft([stuck, other])).toEqual([{ accountId: stuck }]);

    const next = await createAccount();
    createdAccountIds.push(next);
    await deleteTestAccounts(createdAccountIds);
    expect(await accountsLeft([stuck, next])).toEqual([{ accountId: stuck }]);
  });
});

describe("deleteTestAccountAuditRows", () => {
  const auditRowsOf = (accountId: number, watermark: number) =>
    db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(
        and(
          gt(auditLog.auditId, watermark),
          eq(auditLog.tableName, "accounts"),
          eq(auditLog.rowPk, String(accountId))
        )
      );

  it("deletes the audit rows of accounts whose name starts with the prefix, and no others", async () => {
    const watermark = await maxAuditId();
    const accountId = await createAccount();
    const otherId = await createAccount();
    const prefix = `Audit Cleanup Probe ${accountId}`;
    await db
      .update(accounts)
      .set({ accountName: `${prefix} left behind` })
      .where(eq(accounts.accountId, accountId));
    // The delete writes a row too, which holds the name only in before_data.
    await deleteTestAccounts([accountId]);
    const kept = await auditRowsOf(otherId, watermark);

    await deleteTestAccountAuditRows(prefix);

    // The insert, from before the rename, has another name and stays.
    expect(await auditRowsOf(accountId, watermark)).toEqual([{ action: "INSERT" }]);
    expect(await auditRowsOf(otherId, watermark)).toEqual(kept);
  });
});
