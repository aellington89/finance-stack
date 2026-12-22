import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accounts,
  transactions,
  transactionCategories,
  accountBalanceHistory,
  auditLog,
  balanceTransfers,
  recurringTransactions,
  budgetCaps,
  budgetTotals,
  accountTerms,
} from "@/drizzle/schema";
import {
  submitTransaction,
  updateTransaction,
  duplicateTransaction,
  deleteTransaction,
} from "@/lib/actions/transaction";
import { createAccount, deleteAccount } from "@/lib/actions/account";
import { createTransactionCategory, deleteTransactionCategory } from "@/lib/actions/categories";
import {
  createBalanceTransfer,
  updateBalanceTransfer,
  deleteBalanceTransfer,
} from "@/lib/actions/balance-transfer";
import { auditedTransaction } from "@/lib/db/audited";
import { runDueTemplates } from "@/lib/recurring/materialize";
import {
  createRecurringTransaction,
  updateRecurringTransaction,
  deleteRecurringTransaction,
} from "@/lib/actions/recurring-transaction";
import {
  createBudget,
  createBudgetTotal,
  stopBudget,
  stopBudgetTotal,
  updateBudget,
  updateBudgetTotal,
} from "@/lib/actions/budget";
import { deleteLiabilityTerms, saveLiabilityTerms } from "@/lib/actions/liability-terms";
import { allocatedOn } from "@/lib/queries/budgets";
import { maxAuditId } from "../audit-watermark";

// The session vitest-setup.ts installs by default.
const SESSION_USER_ID = "00000000-0000-0000-0000-000000000000";
const SESSION_USER_NAME = "integration-test-user";

const ACCOUNT_NAME = "Audit Test Account";
const ACTION_ACCOUNT_NAME = "Audit Test Account (via action)";
const CATEGORY_NAME = "Audit Test Category";
const TYPE_CREDIT_CARD = 15; // Current Liability
const emptyState = { success: false, errors: {}, message: "" };

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) fd.append(key, val);
  return fd;
}

let accountId: number;
let createdAccountIds: number[];
// Highest audit_id that existed before the current test. Everything above it is
// this test's doing — which is both how the assertions ignore history from
// earlier runs and how the cleanup avoids discarding it. Safe because
// vitest.config.ts sets fileParallelism: false and tests within a file are
// sequential, so nothing else is writing audit_log concurrently.
let auditWatermark: number;

/** Audit rows this test caused for one row of one table, oldest first. */
function auditRowsFor(tableName: string, rowPk: number | string) {
  return db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tableName, tableName),
        eq(auditLog.rowPk, String(rowPk)),
        gt(auditLog.auditId, auditWatermark)
      )
    )
    .orderBy(auditLog.auditId);
}

/** How many audit rows this test has caused for a table so far. */
async function auditCountFor(tableName: string): Promise<number> {
  const [{ count }] = await db
    .select({ count: sql<number>`cast(count(*) as integer)` })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tableName, tableName),
        gt(auditLog.auditId, auditWatermark)
      )
    );
  return count;
}

beforeEach(async () => {
  // The monthly total is one for the whole app, and one left in force (a dev
  // server's, say) refuses the budget and total actions below. Deleted before
  // the watermark, so no case reads that delete's audit rows.
  await db.delete(budgetTotals);
  // Nothing seeds account_terms, so anything in it is a killed run's or a dev
  // server's: emptied ahead of the watermark too (Issue #597).
  await db.delete(accountTerms);
  auditWatermark = await maxAuditId();

  createdAccountIds = [];
  const [inserted] = await db
    .insert(accounts)
    .values({ accountName: ACCOUNT_NAME, accountTypeId: 1 })
    .returning({ accountId: accounts.accountId });
  accountId = inserted.accountId;
  createdAccountIds.push(accountId);
});

afterEach(async () => {
  // Recurring templates before accounts: their account keys are RESTRICT.
  await db
    .delete(recurringTransactions)
    .where(inArray(recurringTransactions.accountId, createdAccountIds));
  // Balance transfers first: a linked posting's foreign key is RESTRICT.
  await db.execute(sql`
    DELETE FROM balance_transfers bt
    USING transactions p
    WHERE p.transaction_id = bt.transfer_transaction_id
      AND p.account_id IN (${sql.join(createdAccountIds.map((id) => sql`${id}`), sql`, `)})
  `);
  await db
    .delete(transactions)
    .where(inArray(transactions.accountId, createdAccountIds));
  await db
    .delete(accountBalanceHistory)
    .where(inArray(accountBalanceHistory.accountId, createdAccountIds));
  await db
    .delete(accounts)
    .where(inArray(accounts.accountId, createdAccountIds));
  await db
    .delete(transactionCategories)
    .where(eq(transactionCategories.transactionCategory, CATEGORY_NAME));

  // Last: the deletes above are themselves audited.
  await db.delete(auditLog).where(gt(auditLog.auditId, auditWatermark));
});

async function insertTransaction(amount: string, date = "2024-05-01") {
  const result = await submitTransaction(
    emptyState,
    makeFormData({
      transactionDescription: "Audit subject",
      transactionDate: date,
      amount,
      accountId: String(accountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    })
  );
  expect(result.success).toBe(true);

  const [row] = await db
    .select({ id: transactions.transactionId })
    .from(transactions)
    .where(eq(transactions.accountId, accountId));
  return row.id;
}

describe("audit logging — transaction lifecycle", () => {
  it("records actor and before/after for create, update and delete", async () => {
    const txnId = await insertTransaction("-82.50");

    await updateTransaction(
      emptyState,
      makeFormData({
        transactionId: String(txnId),
        transactionDescription: "Audit subject",
        transactionDate: "2024-05-01",
        amount: "-99.99",
        accountId: String(accountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );

    await deleteTransaction(
      emptyState,
      makeFormData({ transactionId: String(txnId) })
    );

    const rows = await auditRowsFor("transactions", txnId);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);

    // Actor, on every one of them.
    for (const row of rows) {
      expect(row.actorSource).toBe("app");
      expect(row.actorUserId).toBe(SESSION_USER_ID);
      expect(row.actorLabel).toBe(SESSION_USER_NAME);
    }

    const [insertRow, updateRow, deleteRow] = rows;

    expect(insertRow.beforeData).toBeNull();
    expect(insertRow.afterData).toMatchObject({
      transaction_description: "Audit subject",
    });
    expect(deleteRow.beforeData).toMatchObject({
      transaction_description: "Audit subject",
    });
    expect(deleteRow.afterData).toBeNull();

    // The acceptance criterion: the old and new amount on an edit. Read through
    // `->>` rather than off the parsed jsonb — to_jsonb() renders a numeric
    // column as a JSON *number*, so JSON.parse would hand back -82.5 and lose
    // the scale. This is also the query shape docs/audit-log.md documents.
    const amounts = (
      await db.execute(sql`
        SELECT before_data ->> 'amount' AS was,
               after_data  ->> 'amount' AS now
        FROM audit_log
        WHERE audit_id = ${updateRow.auditId}
      `)
    ).rows as { was: string; now: string }[];

    expect(amounts[0].was).toBe("-82.50");
    expect(amounts[0].now).toBe("-99.99");
    expect(updateRow.changedColumns).toEqual(["amount"]);
  });

  // Issue #241's acceptance criterion: "audit trail shows the duplicate
  // relationship". Nothing in the trigger changed for it — to_jsonb(NEW)
  // picks up duplicated_from_transaction_id like any other column.
  it("records a duplicate's source in its INSERT row, and nothing on the source", async () => {
    const sourceId = await insertTransaction("-82.50");

    const result = await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: String(sourceId),
        transactionDescription: "Audit subject (copy)",
        transactionDate: "2024-06-01",
        amount: "-82.50",
        accountId: String(accountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result.success).toBe(true);

    const [copy] = await db
      .select({ id: transactions.transactionId })
      .from(transactions)
      .where(eq(transactions.duplicatedFromTransactionId, sourceId));

    const copyRows = await auditRowsFor("transactions", copy.id);
    expect(copyRows.map((r) => r.action)).toEqual(["INSERT"]);
    expect(copyRows[0].actorSource).toBe("app");
    expect(copyRows[0].actorUserId).toBe(SESSION_USER_ID);
    expect(copyRows[0].actorLabel).toBe(SESSION_USER_NAME);

    // Through `->>`, the shape docs/audit-log.md documents for finding copies.
    const linked = (
      await db.execute(sql`
        SELECT row_pk
        FROM audit_log
        WHERE table_name = 'transactions'
          AND action = 'INSERT'
          AND after_data ->> 'duplicated_from_transaction_id' = ${String(sourceId)}
          AND audit_id > ${auditWatermark}
      `)
    ).rows as { row_pk: string }[];
    expect(linked).toEqual([{ row_pk: String(copy.id) }]);

    // The source was read, never written: its own creation is all there is.
    const sourceRows = await auditRowsFor("transactions", sourceId);
    expect(sourceRows.map((r) => r.action)).toEqual(["INSERT"]);
  });

  it("does not audit derived balance history", async () => {
    await insertTransaction("-25.00");

    // rebuildAccountBalance() rewrites the whole series on every write; a
    // trigger here would bury the signal. Pinned so adding one is deliberate.
    expect(await auditCountFor("account_balance_history")).toBe(0);
  });

  it("writes no audit row when the transaction rolls back", async () => {
    const before = await auditCountFor("transactions");

    await expect(
      auditedTransaction(async (tx) => {
        await tx.insert(transactions).values({
          transactionDescription: "Rolled back",
          transactionDate: "2024-05-02",
          accountId,
          amount: "-1.00",
          relatedAccountId: null,
          transactionTypeId: 1,
          transactionCategoryId: 1,
        });
        throw new Error("forced rollback");
      })
    ).rejects.toThrow("forced rollback");

    expect(await auditCountFor("transactions")).toBe(before);
  });
});

describe("audit logging — actor attribution", () => {
  it("attributes a write made outside auditedTransaction to the database role", async () => {
    // This is the importer's path: no GUC set, so the trigger falls back to
    // current_user rather than recording an anonymous change.
    const [inserted] = await db
      .insert(transactions)
      .values({
        transactionDescription: "Direct write",
        transactionDate: "2024-05-03",
        accountId,
        amount: "-5.00",
        relatedAccountId: null,
        transactionTypeId: 1,
        transactionCategoryId: 1,
      })
      .returning({ id: transactions.transactionId });

    const [row] = await auditRowsFor("transactions", inserted.id);
    expect(row.actorSource).toBe("database");
    expect(row.actorUserId).toBeNull();

    const [{ user }] = (
      await db.execute(sql`SELECT current_user AS user`)
    ).rows as { user: string }[];
    expect(row.actorLabel).toBe(user);
  });

  it("does not leak an actor onto the next write on the same pooled connection", async () => {
    // set_config(..., true) is transaction-local. Were it session-scoped, the
    // setting would outlive the audited write on that pooled connection and the
    // unattributed follow-up below would inherit the signed-in user.
    const attributedId = await insertTransaction("-11.00");
    const [attributed] = await auditRowsFor("transactions", attributedId);
    expect(attributed.actorUserId).toBe(SESSION_USER_ID);

    const [inserted] = await db
      .insert(transactions)
      .values({
        transactionDescription: "Unattributed follow-up",
        transactionDate: "2024-05-04",
        accountId,
        amount: "-12.00",
        relatedAccountId: null,
        transactionTypeId: 1,
        transactionCategoryId: 1,
      })
      .returning({ id: transactions.transactionId });

    const [row] = await auditRowsFor("transactions", inserted.id);
    expect(row.actorSource).toBe("database");
    expect(row.actorUserId).toBeNull();
    expect(row.actorLabel).not.toBe(SESSION_USER_NAME);
  });
});

describe("audit logging — other audited tables", () => {
  it("audits account creation through the server action", async () => {
    const result = await createAccount(
      emptyState,
      makeFormData({
        accountName: ACTION_ACCOUNT_NAME,
        accountTypeId: "1",
      })
    );
    expect(result.success).toBe(true);

    const [created] = await db
      .select({ id: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.accountName, ACTION_ACCOUNT_NAME));
    createdAccountIds.push(created.id);

    const [row] = await auditRowsFor("accounts", created.id);
    expect(row.action).toBe("INSERT");
    expect(row.actorSource).toBe("app");
    expect(row.afterData).toMatchObject({ account_name: ACTION_ACCOUNT_NAME });
  });

  it("audits lookup-table edits, which retroactively change what transactions mean", async () => {
    const result = await createTransactionCategory(
      emptyState,
      makeFormData({ name: CATEGORY_NAME })
    );
    expect(result.success).toBe(true);

    const [created] = await db
      .select({ id: transactionCategories.transactionCategoryId })
      .from(transactionCategories)
      .where(eq(transactionCategories.transactionCategory, CATEGORY_NAME));

    const [row] = await auditRowsFor("transaction_categories", created.id);
    expect(row.action).toBe("INSERT");
    expect(row.actorSource).toBe("app");
    expect(row.actorLabel).toBe(SESSION_USER_NAME);
  });
});

describe("audit logging — balance transfers (Issue #417)", () => {
  it("audits create, edit and delete through the actions, and a fee unlink", async () => {
    const [card] = await db
      .insert(accounts)
      .values({ accountName: "Audit Test Card", accountTypeId: 15 })
      .returning({ accountId: accounts.accountId });
    createdAccountIds.push(card.accountId);

    const [posting, fee] = await db
      .insert(transactions)
      .values([
        {
          transactionDescription: "Audit transfer posting",
          transactionDate: "2024-05-01",
          accountId: card.accountId,
          amount: "-2000.00",
          transactionTypeId: 1,
          transactionCategoryId: 1,
        },
        {
          transactionDescription: "Audit transfer fee",
          transactionDate: "2024-05-04",
          accountId: card.accountId,
          amount: "-60.00",
          transactionTypeId: 2,
          transactionCategoryId: 1,
        },
      ])
      .returning({ id: transactions.transactionId });

    const fields = {
      accountId: String(card.accountId),
      transferTransactionId: String(posting.id),
      feeTransactionId: String(fee.id),
      promoEndDate: "2025-11-01",
      promoApr: "0",
    };

    expect((await createBalanceTransfer(emptyState, makeFormData(fields))).success).toBe(true);
    const [bt] = await db
      .select({ id: balanceTransfers.balanceTransferId })
      .from(balanceTransfers)
      .where(eq(balanceTransfers.transferTransactionId, posting.id));

    expect(
      (
        await updateBalanceTransfer(
          emptyState,
          makeFormData({ ...fields, balanceTransferId: String(bt.id), promoApr: "2.5" })
        )
      ).success
    ).toBe(true);

    // Deleting the fee unlinks it through ON DELETE SET NULL, which is a row
    // UPDATE: the trigger records it, attributed to whoever deleted the fee.
    expect(
      (await deleteTransaction(emptyState, makeFormData({ transactionId: String(fee.id) })))
        .success
    ).toBe(true);

    expect(
      (
        await deleteBalanceTransfer(
          emptyState,
          makeFormData({ balanceTransferId: String(bt.id) })
        )
      ).success
    ).toBe(true);

    const rows = await auditRowsFor("balance_transfers", bt.id);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "UPDATE", "DELETE"]);
    for (const row of rows) {
      expect(row.actorSource).toBe("app");
      expect(row.actorUserId).toBe(SESSION_USER_ID);
    }
    expect(rows[0].afterData).toMatchObject({
      transfer_transaction_id: posting.id,
      fee_transaction_id: fee.id,
    });
    expect(rows[1].changedColumns).toEqual(["promo_apr"]);
    expect(rows[2].changedColumns).toEqual(["fee_transaction_id"]);
    expect(rows[2].afterData).toMatchObject({ fee_transaction_id: null });
    expect(rows[3].beforeData).toMatchObject({ transfer_transaction_id: posting.id });
  });
});

describe("audit logging — recurring transactions (Issue #135)", () => {
  it("attributes rows the scheduler creates to recurring-schedule, with the link in after_data (AC27)", async () => {
    const [template] = await db
      .insert(recurringTransactions)
      .values({
        transactionDescription: "Audit recurring",
        amount: "-9.99",
        accountId,
        transactionTypeId: 1,
        transactionCategoryId: 1,
        cadence: "monthly",
        anchorDate: "2020-03-31",
        nextRunDate: "2020-03-31",
      })
      .returning({ id: recurringTransactions.recurringTransactionId });

    await runDueTemplates({ today: "2020-04-30" });

    const created = await db
      .select({ id: transactions.transactionId })
      .from(transactions)
      .where(eq(transactions.recurringTransactionId, template.id))
      .orderBy(transactions.recurringOccurrenceDate);
    expect(created).toHaveLength(2);

    const [insertRow] = await auditRowsFor("transactions", created[1].id);
    expect(insertRow).toMatchObject({
      action: "INSERT",
      actorSource: "database",
      actorUserId: null,
      actorLabel: "recurring-schedule",
    });
    expect(insertRow.afterData).toMatchObject({
      recurring_transaction_id: template.id,
      recurring_occurrence_date: "2020-04-30",
      transaction_date: "2020-04-30",
    });

    // The template's own advance is audited the same way. Its insert came
    // straight from the test's connection, so it carries the role's name.
    const templateRows = await auditRowsFor("recurring_transactions", template.id);
    expect(templateRows.map((r) => r.action)).toEqual(["INSERT", "UPDATE"]);
    expect(templateRows[0].actorLabel).not.toBe("recurring-schedule");
    expect(templateRows[1]).toMatchObject({ actorSource: "database", actorLabel: "recurring-schedule" });
    expect(templateRows[1].changedColumns).toEqual(["next_run_date"]);
    expect(templateRows[1].afterData).toMatchObject({ next_run_date: "2020-05-31" });
  });

  it("audits template create, edit and delete through the actions (AC28)", async () => {
    const fields = {
      transactionDescription: "Audit template",
      amount: "-5.00",
      accountId: String(accountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
      cadence: "monthly",
      intervalCount: "1",
      nextRunDate: "2031-01-15",
    };
    expect(await createRecurringTransaction(emptyState, makeFormData(fields))).toMatchObject({ success: true });
    const [template] = await db
      .select({ id: recurringTransactions.recurringTransactionId })
      .from(recurringTransactions)
      .where(eq(recurringTransactions.accountId, accountId));

    const idField = { recurringTransactionId: String(template.id) };
    expect(
      await updateRecurringTransaction(emptyState, makeFormData({ ...fields, ...idField, amount: "-6.00" }))
    ).toMatchObject({ success: true });
    expect(await deleteRecurringTransaction(emptyState, makeFormData(idField))).toMatchObject({ success: true });

    const rows = await auditRowsFor("recurring_transactions", template.id);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    for (const row of rows) {
      expect(row.actorSource).toBe("app");
      expect(row.actorUserId).toBe(SESSION_USER_ID);
      expect(row.actorLabel).toBe(SESSION_USER_NAME);
    }
    expect(rows[0].afterData).toMatchObject({ cadence: "monthly", anchor_date: "2031-01-15", is_active: true });
    expect(rows[1].changedColumns).toEqual(["amount"]);
    expect(rows[2].beforeData).toMatchObject({ recurring_transaction_id: template.id });
  });
});

/** Every row was written by the session vitest-setup.ts signs in. */
function expectSessionActor(rows: { actorSource: string; actorUserId: string | null; actorLabel: string | null }[]) {
  for (const row of rows) {
    expect(row.actorSource).toBe("app");
    expect(row.actorUserId).toBe(SESSION_USER_ID);
    expect(row.actorLabel).toBe(SESSION_USER_NAME);
  }
}

describe("audit logging — budget caps (Issue #542)", () => {
  // The trigger alone, from the test's own connection. The cases after it go
  // through the actions, which name the signed-in user.
  it("audits each insert, update and delete on budget_caps, a cascaded delete included", async () => {
    const [category] = await db
      .insert(transactionCategories)
      .values({ transactionCategory: CATEGORY_NAME })
      .returning({ id: transactionCategories.transactionCategoryId });
    const [cap] = await db
      .insert(budgetCaps)
      .values({ transactionCategoryId: category.id, startsOn: "2020-03-01", period: "month", amount: "600.00" })
      .returning({ id: budgetCaps.budgetCapId });
    await db.update(budgetCaps).set({ amount: "650.00" }).where(eq(budgetCaps.budgetCapId, cap.id));
    // ON DELETE CASCADE deletes the cap row by row, so the trigger fires for it.
    await db.delete(transactionCategories).where(eq(transactionCategories.transactionCategoryId, category.id));

    const rows = await auditRowsFor("budget_caps", cap.id);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(rows[0].afterData).toMatchObject({
      budget_cap_id: cap.id,
      transaction_category_id: category.id,
      starts_on: "2020-03-01",
      period: "month",
    });
    expect(rows[1].changedColumns).toEqual(["amount"]);
    expect(rows[2].beforeData).toMatchObject({ budget_cap_id: cap.id, transaction_category_id: category.id });
  });

  async function auditCategory(): Promise<number> {
    const [category] = await db
      .insert(transactionCategories)
      .values({ transactionCategory: CATEGORY_NAME })
      .returning({ id: transactionCategories.transactionCategoryId });
    return category.id;
  }

  it("attributes each budget action's row to the signed-in user (AC8)", async () => {
    const categoryId = await auditCategory();
    const loaded = await db.execute<{ month: string }>(sql`SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS month`);
    const fields = { transactionCategoryId: String(categoryId), loadedMonth: loaded.rows[0].month };

    // With no cap last month: added (INSERT), edited (the upsert's UPDATE), then
    // stopped, which leaves no change this month (DELETE).
    expect(await createBudget(emptyState, makeFormData({ ...fields, period: "month", amount: "600" }))).toMatchObject({
      success: true,
    });
    expect(await updateBudget(emptyState, makeFormData({ ...fields, period: "year", amount: "7200" }))).toMatchObject({
      success: true,
    });
    expect(await stopBudget(emptyState, makeFormData(fields))).toMatchObject({ success: true });

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "budget_caps"), gt(auditLog.auditId, auditWatermark)))
      .orderBy(auditLog.auditId);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(new Set(rows.map((r) => r.rowPk)).size).toBe(1);
    expectSessionActor(rows);
    expect(rows[0].afterData).toMatchObject({ transaction_category_id: categoryId, period: "month" });
    expect(rows[1].changedColumns).toEqual(["amount", "period"]);
  });

  it("attributes a delete's cascade to its caps to the signed-in user (AC8)", async () => {
    const categoryId = await auditCategory();
    await db.insert(budgetCaps).values([
      { transactionCategoryId: categoryId, startsOn: "2020-01-01", period: "month", amount: "600.00" },
      { transactionCategoryId: categoryId, startsOn: "2020-03-01", period: null, amount: null },
    ]);
    const watermark = await maxAuditId();

    const result = await deleteTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: String(categoryId) })
    );
    expect(result.success).toBe(true);

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "budget_caps"), gt(auditLog.auditId, watermark)))
      .orderBy(auditLog.auditId);
    expect(rows.map((r) => r.action)).toEqual(["DELETE", "DELETE"]);
    expectSessionActor(rows);
  });
});

describe("audit logging — the monthly total (Issue #554)", () => {
  // The trigger alone, from the test's own connection. The cases after it go
  // through the actions, which name the signed-in user.
  it("audits each insert, update and delete on budget_totals (AC9)", async () => {
    const [total] = await db
      .insert(budgetTotals)
      .values({ startsOn: "2019-03-01", amount: "3000.00" })
      .returning({ id: budgetTotals.budgetTotalId });
    try {
      await db.update(budgetTotals).set({ amount: null }).where(eq(budgetTotals.budgetTotalId, total.id));
    } finally {
      // Always, so a failure can't leave a 2019 total for budgets.test.ts to trip on.
      await db.delete(budgetTotals).where(eq(budgetTotals.budgetTotalId, total.id));
    }

    const rows = await auditRowsFor("budget_totals", total.id);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(rows[0].afterData).toMatchObject({
      budget_total_id: total.id,
      starts_on: "2019-03-01",
      amount: 3000,
    });
    expect(rows[1].changedColumns).toEqual(["amount"]);
    expect(rows[2].beforeData).toMatchObject({ budget_total_id: total.id, amount: null });
  });

  /**
   * This month as the dialog posts it, and an amount clear of whatever is
   * already allocated, so the total's own check can't refuse it.
   */
  async function totalFields(): Promise<{ loadedMonth: string; amount: (extra: number) => string }> {
    const result = await db.execute<{ month: string; allocated: string }>(sql`
      SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS month, ${allocatedOn(sql`CURRENT_DATE`)}::text AS allocated
    `);
    const { month, allocated } = result.rows[0];
    return { loadedMonth: month, amount: (extra) => (Number(allocated) + extra).toFixed(2) };
  }

  async function totalAuditRows(watermark: number) {
    return db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "budget_totals"), gt(auditLog.auditId, watermark)))
      .orderBy(auditLog.auditId);
  }

  /** The app writes only this month's row, so that's all a test can leave. */
  async function deleteThisMonthsTotal() {
    await db.execute(sql`DELETE FROM budget_totals WHERE starts_on = date_trunc('month', CURRENT_DATE::timestamp)::date`);
  }

  it("attributes each total action's row to the signed-in user (AC9)", async () => {
    const { loadedMonth, amount } = await totalFields();
    try {
      // With no total last month: set (INSERT), edited (the upsert's UPDATE),
      // then stopped, which leaves no change this month (DELETE).
      expect(await createBudgetTotal(emptyState, makeFormData({ loadedMonth, amount: amount(3000) }))).toMatchObject({
        success: true,
      });
      expect(await updateBudgetTotal(emptyState, makeFormData({ loadedMonth, amount: amount(3500) }))).toMatchObject({
        success: true,
      });
      expect(await stopBudgetTotal(emptyState, makeFormData({ loadedMonth }))).toMatchObject({ success: true });
    } finally {
      await deleteThisMonthsTotal();
    }

    const rows = await totalAuditRows(auditWatermark);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(new Set(rows.map((r) => r.rowPk)).size).toBe(1);
    expectSessionActor(rows);
    expect(rows[1].changedColumns).toEqual(["amount"]);
  });

  it("writes no audit row for a total edit that changes nothing (AC9)", async () => {
    const { loadedMonth, amount } = await totalFields();
    try {
      await createBudgetTotal(emptyState, makeFormData({ loadedMonth, amount: amount(3000) }));
      const watermark = await maxAuditId();

      expect(await updateBudgetTotal(emptyState, makeFormData({ loadedMonth, amount: amount(3000) }))).toMatchObject({
        success: true,
      });

      expect(await totalAuditRows(watermark)).toEqual([]);
    } finally {
      await deleteThisMonthsTotal();
    }
  });
});

describe("audit logging — liability terms (Issue #597)", () => {
  // The trigger alone, from the test's own connection. The cases after it go
  // through the actions, which name the signed-in user.
  it("audits each insert, update and delete on account_terms, a cascaded delete included", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ accountName: ACCOUNT_NAME, accountTypeId: 1 })
      .returning({ id: accounts.accountId });
    createdAccountIds.push(account.id);
    const [term] = await db
      .insert(accountTerms)
      .values({ accountId: account.id, effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" })
      .returning({ id: accountTerms.accountTermId });
    await db.update(accountTerms).set({ apr: "21.490" }).where(eq(accountTerms.accountTermId, term.id));
    // ON DELETE CASCADE deletes the change row by row, so the trigger fires for it.
    await db.delete(accounts).where(eq(accounts.accountId, account.id));

    const rows = await auditRowsFor("account_terms", term.id);
    expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(rows[0].afterData).toMatchObject({
      account_term_id: term.id,
      account_id: account.id,
      effective_on: "2020-03-17",
      apr: 19.99,
      credit_limit: 4000,
    });
    expect(rows[1].changedColumns).toEqual(["apr"]);
    expect(rows[2].beforeData).toMatchObject({ account_term_id: term.id, account_id: account.id, apr: 21.49 });
  });

  it("attributes a saved change's row to the signed-in user (AC8)", async () => {
    // The save refuses an account that isn't a liability.
    const [card] = await db
      .insert(accounts)
      .values({ accountName: ACCOUNT_NAME, accountTypeId: TYPE_CREDIT_CARD })
      .returning({ id: accounts.accountId });
    createdAccountIds.push(card.id);
    const watermark = await maxAuditId();

    const result = await saveLiabilityTerms(
      emptyState,
      makeFormData({ accountId: String(card.id), effectiveOn: "2020-03-17", apr: "19.99", creditLimit: "" })
    );
    expect(result.success).toBe(true);

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "account_terms"), gt(auditLog.auditId, watermark)))
      .orderBy(auditLog.auditId);
    expect(rows.map((r) => r.action)).toEqual(["INSERT"]);
    expectSessionActor(rows);
    expect(rows[0].afterData).toMatchObject({
      account_id: card.id,
      effective_on: "2020-03-17",
      apr: 19.99,
      credit_limit: null,
    });
  });

  it("audits an edit as one update, and an edit that changes nothing not at all (AC8)", async () => {
    const [card] = await db
      .insert(accounts)
      .values({ accountName: ACCOUNT_NAME, accountTypeId: TYPE_CREDIT_CARD })
      .returning({ id: accounts.accountId });
    createdAccountIds.push(card.id);
    const [term] = await db
      .insert(accountTerms)
      .values({ accountId: card.id, effectiveOn: "2020-03-17", apr: "19.990", creditLimit: null })
      .returning({ id: accountTerms.accountTermId });
    const watermark = await maxAuditId();
    const edit = (apr: string) =>
      saveLiabilityTerms(
        emptyState,
        makeFormData({
          accountId: String(card.id),
          loadedTermId: String(term.id),
          effectiveOn: "2020-03-17",
          apr,
          creditLimit: "",
        })
      );
    const termRows = () =>
      db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.tableName, "account_terms"), gt(auditLog.auditId, watermark)))
        .orderBy(auditLog.auditId);

    // Equal as a number: the stored value is 19.990.
    expect(await edit("19.99")).toMatchObject({ success: true });
    expect(await termRows()).toEqual([]);

    expect(await edit("22.49")).toMatchObject({ success: true });
    const rows = await termRows();
    expect(rows.map((r) => r.action)).toEqual(["UPDATE"]);
    expectSessionActor(rows);
    expect(rows[0].changedColumns).toEqual(["apr"]);
  });

  it("attributes a deleted change's row to the signed-in user (AC8)", async () => {
    const [term] = await db
      .insert(accountTerms)
      .values({ accountId, effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" })
      .returning({ id: accountTerms.accountTermId });
    const watermark = await maxAuditId();

    const result = await deleteLiabilityTerms(emptyState, makeFormData({ accountTermId: String(term.id) }));
    expect(result.success).toBe(true);

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "account_terms"), gt(auditLog.auditId, watermark)))
      .orderBy(auditLog.auditId);
    expect(rows.map((r) => r.action)).toEqual(["DELETE"]);
    expectSessionActor(rows);
    expect(rows[0].beforeData).toMatchObject({ account_term_id: term.id, account_id: accountId, apr: 19.99 });
  });

  it("attributes an account delete's cascade to its changes to the signed-in user", async () => {
    // The beforeEach account has no transactions, so deleteAccount allows it.
    await db.insert(accountTerms).values([
      { accountId, effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" },
      { accountId, effectiveOn: "2020-07-09", apr: null, creditLimit: null },
    ]);
    const watermark = await maxAuditId();

    // Success redirects, which the test setup stubs, so there's no state to read.
    await deleteAccount(emptyState, makeFormData({ accountId: String(accountId) }));
    expect(await db.select().from(accounts).where(eq(accounts.accountId, accountId))).toEqual([]);

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "account_terms"), gt(auditLog.auditId, watermark)))
      .orderBy(auditLog.auditId);
    expect(rows.map((r) => r.action)).toEqual(["DELETE", "DELETE"]);
    expectSessionActor(rows);
  });
});
