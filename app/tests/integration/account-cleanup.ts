// The one cleanup for accounts an integration test creates (Issue #539). Not a
// *.test.ts file, so the integration project's include glob doesn't collect it.

import { and, eq, like, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalanceHistory, accounts, auditLog, transactions } from "@/drizzle/schema";

/**
 * Deletes accounts with their transactions and balance history, and empties
 * `ids`.
 *
 * Another process on Finances_Test (a Playwright run, `next dev`) can give any
 * open account a balance row for today at any moment, through
 * ensureTodayBalances(). Locking the account first waits for an insert in
 * flight, whose row the history delete then sees, and holds off the next one.
 * Each account has its own transaction, so this never holds one account while
 * it waits for another, and can't deadlock with that insert.
 *
 * `ids` is emptied before anything is deleted, so an account that can't be
 * deleted fails the one test it follows and not every test after it. The other
 * accounts are still deleted, and then the first error is thrown. Delete
 * recurring templates first: their foreign key is ON DELETE RESTRICT.
 */
export async function deleteTestAccounts(ids: number[]): Promise<void> {
  const errors: unknown[] = [];
  for (const accountId of ids.splice(0)) {
    try {
      await deleteTestAccount(accountId);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}

/** Deletes every account whose name starts with `prefix`, as deleteTestAccounts() does. */
export async function deleteTestAccountsNamed(prefix: string): Promise<void> {
  const rows = await db
    .select({ accountId: accounts.accountId })
    .from(accounts)
    .where(like(accounts.accountName, `${prefix}%`));
  await deleteTestAccounts(rows.map((row) => row.accountId));
}

/**
 * Deletes the audit rows of accounts whose name starts with `prefix`. Run it
 * after the accounts are deleted, since deleting one writes a row too.
 */
export async function deleteTestAccountAuditRows(prefix: string): Promise<void> {
  await db
    .delete(auditLog)
    .where(
      and(
        eq(auditLog.tableName, "accounts"),
        sql`coalesce(${auditLog.afterData}, ${auditLog.beforeData}) ->> 'account_name' LIKE ${`${prefix}%`}`
      )
    );
}

async function deleteTestAccount(accountId: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.accountId, accountId))
      .for("update");
    await tx
      .delete(transactions)
      .where(or(eq(transactions.accountId, accountId), eq(transactions.relatedAccountId, accountId)));
    await tx.delete(accountBalanceHistory).where(eq(accountBalanceHistory.accountId, accountId));
    await tx.delete(accounts).where(eq(accounts.accountId, accountId));
  });
}
