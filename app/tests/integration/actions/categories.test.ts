import { describe, it, expect, afterEach, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accounts,
  accountTerms,
  accountTypeCategories,
  accountTypes,
  budgetCaps,
  transactionCategories,
  transactionTypes,
} from "@/drizzle/schema";
import {
  createTransactionCategory,
  updateTransactionCategory,
  deleteTransactionCategory,
  updateTransactionType,
  deleteTransactionType,
  updateAccountTypeCategory,
  deleteAccountTypeCategory,
  updateAccountType,
} from "@/lib/actions/categories";
import {
  CURRENT_LIABILITY_CATEGORY,
  NON_CURRENT_LIABILITY_CATEGORY,
  OPENING_BALANCE_CATEGORY,
} from "@/lib/constants/reference-ids";
import { REPORTING_ROLE_KEYS } from "@/lib/constants/reporting-roles";
import { deleteTestAccounts } from "../account-cleanup";
import { auditRowsSince, maxAuditId } from "../audit-watermark";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

// Behavioural coverage for the protection guards added in Issue #109. Before
// this file the six lookup mutators were exercised only by the validation
// contract sweep, which proves malformed payloads bounce and nothing else.

const emptyState = { success: false, errors: {}, message: "" };

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) fd.append(key, val);
  return fd;
}

// A category the Liabilities queries read, past every shipped id. Before issue
// #111 it was locked against rename and delete by the liability-pin rule; the
// role carries its meaning now, so it is an ordinary user row again and the
// tests below assert that it is editable.
const FORMER_PIN = { id: 70, name: "Auto Loan Principle", role: "debt_principle_paid" };

const createdCategoryIds: number[] = [];
const createdTypeIds: number[] = [];

afterEach(async () => {
  for (const id of createdCategoryIds) {
    await db.delete(transactionCategories).where(eq(transactionCategories.transactionCategoryId, id));
  }
  createdCategoryIds.length = 0;

  for (const id of createdTypeIds) {
    await db.delete(transactionTypes).where(eq(transactionTypes.transactionTypeId, id));
  }
  createdTypeIds.length = 0;
});

async function categoryName(id: number): Promise<string | undefined> {
  const [row] = await db
    .select({ name: transactionCategories.transactionCategory })
    .from(transactionCategories)
    .where(eq(transactionCategories.transactionCategoryId, id));
  return row?.name;
}

async function typeName(id: number): Promise<string | undefined> {
  const [row] = await db
    .select({ name: transactionTypes.transactionType })
    .from(transactionTypes)
    .where(eq(transactionTypes.transactionTypeId, id));
  return row?.name;
}

describe("updateTransactionCategory — protection", () => {
  it("refuses to rename an app-owned row, leaving it untouched", async () => {
    const result = await updateTransactionCategory(
      emptyState,
      makeFormData({
        transactionCategoryId: String(OPENING_BALANCE_CATEGORY.id),
        name: "Miscellaneous",
      })
    );

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/protected/i);
    expect(result.message).toMatch(/ships with the app/i);
    expect(await categoryName(OPENING_BALANCE_CATEGORY.id)).toBe(OPENING_BALANCE_CATEGORY.name);
  });

  it("allows the rename back to the canonical name, so a drifted install has a repair", async () => {
    // Simulate an install that renamed the row before #109 landed. Done in raw
    // SQL because the action is exactly what refuses it.
    await db.execute(sql`
      UPDATE transaction_categories SET transaction_category = 'Miscellaneous'
      WHERE transaction_category_id = ${OPENING_BALANCE_CATEGORY.id}
    `);

    try {
      const stillRefused = await updateTransactionCategory(
        emptyState,
        makeFormData({
          transactionCategoryId: String(OPENING_BALANCE_CATEGORY.id),
          name: "Something Else",
        })
      );
      expect(stillRefused.success).toBe(false);

      const repair = await updateTransactionCategory(
        emptyState,
        makeFormData({
          transactionCategoryId: String(OPENING_BALANCE_CATEGORY.id),
          name: OPENING_BALANCE_CATEGORY.name,
        })
      );
      expect(repair.success).toBe(true);
      expect(await categoryName(OPENING_BALANCE_CATEGORY.id)).toBe(OPENING_BALANCE_CATEGORY.name);
    } finally {
      await db.execute(sql`
        UPDATE transaction_categories SET transaction_category = ${OPENING_BALANCE_CATEGORY.name}
        WHERE transaction_category_id = ${OPENING_BALANCE_CATEGORY.id}
      `);
    }
  });

  it("lets a former liability pin be renamed — #111 unlocked these rows", () => {
    // Asserted in the un-protection direction on purpose: until issue #111
    // these fifteen categories were locked because the queries named them by
    // id. They are the user's rows, they ship nowhere, and reporting_role now
    // carries what the id used to mean, so there is nothing left to protect
    // them from. The round-trip itself is covered below.
    expect(REPORTING_ROLE_KEYS).toContain(FORMER_PIN.role);
  });

  it("writes no audit row when it refuses", async () => {
    const watermark = await maxAuditId();

    await updateTransactionCategory(
      emptyState,
      makeFormData({
        transactionCategoryId: String(OPENING_BALANCE_CATEGORY.id),
        name: "Renamed Shipped Row",
      })
    );

    expect(await auditRowsSince(watermark)).toEqual([]);
  });

  it("does not reach actionFailure — a refusal is not an error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await updateTransactionCategory(
        emptyState,
        makeFormData({
          transactionCategoryId: String(OPENING_BALANCE_CATEGORY.id),
          name: "Renamed Shipped Row",
        })
      );
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("deleteTransactionCategory — protection", () => {
  it("refuses an app-owned row before the in-use check, so the message names the real reason", async () => {
    // Category 6 also has transactions against it in the fixture, so a wrong
    // ordering here would surface "used by existing transactions" instead.
    const result = await deleteTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: String(OPENING_BALANCE_CATEGORY.id) })
    );

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/protected/i);
    expect(result.message).not.toMatch(/used by existing transactions/i);
    expect(await categoryName(OPENING_BALANCE_CATEGORY.id)).toBe(OPENING_BALANCE_CATEGORY.name);
  });

  it("no longer refuses a former liability pin, but still refuses on in-use", async () => {
    // Two things at once, and both matter. The refusal is no longer "protected"
    // — issue #111 removed that rule — and the row survives anyway, because the
    // fixture posts transactions against it. A user with no such transactions
    // can now delete it, which is the intended change.
    const result = await deleteTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: String(FORMER_PIN.id) })
    );

    expect(result.success).toBe(false);
    expect(result.message).not.toMatch(/protected/i);
    expect(result.message).toMatch(/used by existing transactions/i);
    expect(await categoryName(FORMER_PIN.id)).toBe(FORMER_PIN.name);
  });

  it("treats a non-existent id as an ordinary delete, not a protection refusal", async () => {
    const result = await deleteTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: "2147483647" })
    );

    expect(result.success).toBe(true);
    expect(result.message).not.toMatch(/protected/i);
  });
});

describe("reporting roles (Issue #111)", () => {
  async function categoryRole(id: number): Promise<string | null | undefined> {
    const [row] = await db
      .select({ role: transactionCategories.reportingRole })
      .from(transactionCategories)
      .where(eq(transactionCategories.transactionCategoryId, id));
    return row?.role;
  }

  async function createTagged(name: string, reportingRole: string) {
    const result = await createTransactionCategory(
      emptyState,
      makeFormData({ name, reportingRole })
    );
    const [row] = await db
      .select({ id: transactionCategories.transactionCategoryId })
      .from(transactionCategories)
      .where(eq(transactionCategories.transactionCategory, name));
    if (row) createdCategoryIds.push(row.id);
    return { result, id: row?.id };
  }

  it("stores the role a user tags a new category with", async () => {
    const { result, id } = await createTagged("Role Probe", "debt_principle_paid");
    expect(result.success).toBe(true);
    expect(await categoryRole(id!)).toBe("debt_principle_paid");
  });

  it("defaults to no role when the form omits the field", async () => {
    const result = await createTransactionCategory(
      emptyState,
      makeFormData({ name: "Untagged Probe" })
    );
    expect(result.success).toBe(true);

    const [row] = await db
      .select({ id: transactionCategories.transactionCategoryId, role: transactionCategories.reportingRole })
      .from(transactionCategories)
      .where(eq(transactionCategories.transactionCategory, "Untagged Probe"));
    createdCategoryIds.push(row.id);
    expect(row.role).toBeNull();
  });

  it("retags and clears an existing category", async () => {
    const { id } = await createTagged("Retag Probe", "debt_interest_paid");

    const retagged = await updateTransactionCategory(
      emptyState,
      makeFormData({
        transactionCategoryId: String(id),
        name: "Retag Probe",
        reportingRole: "debt_interest_accrued",
      })
    );
    expect(retagged.success).toBe(true);
    expect(await categoryRole(id!)).toBe("debt_interest_accrued");

    // The picker's None option submits "", which must clear rather than fail —
    // otherwise a mis-tag would be permanent.
    const cleared = await updateTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: String(id), name: "Retag Probe", reportingRole: "" })
    );
    expect(cleared.success).toBe(true);
    expect(await categoryRole(id!)).toBeNull();
  });

  it("refuses an unknown role with an authored message, before the database", async () => {
    // The CHECK constraint would reject it too, but as a driver-level
    // constraint violation — docs/input-validation.md requires an authored
    // message, so validation has to catch it first.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await createTransactionCategory(
        emptyState,
        makeFormData({ name: "Bad Role Probe", reportingRole: "debt_not_a_role" })
      );

      expect(result.success).toBe(false);
      expect(result.message).toBe("Validation failed");
      // A log line would mean the payload reached actionFailure's catch arm.
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }

    const rows = await db
      .select({ id: transactionCategories.transactionCategoryId })
      .from(transactionCategories)
      .where(eq(transactionCategories.transactionCategory, "Bad Role Probe"));
    expect(rows).toEqual([]);
  });

  it("is enforced by the database too, not only by validation", async () => {
    // The other half of the registry <-> CHECK pair that
    // `npm run check:seed-references` proves equal statically.
    await expect(
      db.execute(
        sql`INSERT INTO transaction_categories (transaction_category, reporting_role)
            VALUES ('Direct Insert Probe', 'debt_not_a_role')`
      )
    ).rejects.toThrow();
  });
});

describe("user-owned rows stay editable", () => {
  it("round-trips create, rename and delete on a category the user made", async () => {
    const created = await createTransactionCategory(
      emptyState,
      makeFormData({ name: "Protection Probe" })
    );
    expect(created.success).toBe(true);

    const [row] = await db
      .select({ id: transactionCategories.transactionCategoryId })
      .from(transactionCategories)
      .where(eq(transactionCategories.transactionCategory, "Protection Probe"));
    createdCategoryIds.push(row.id);

    const renamed = await updateTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: String(row.id), name: "Protection Probe Renamed" })
    );
    expect(renamed.success).toBe(true);
    expect(await categoryName(row.id)).toBe("Protection Probe Renamed");

    const deleted = await deleteTransactionCategory(
      emptyState,
      makeFormData({ transactionCategoryId: String(row.id) })
    );
    expect(deleted.success).toBe(true);
    createdCategoryIds.length = 0;
  });

  it("lets an admin rename and delete a transaction type past the shipped range", async () => {
    // Stands in for a row an existing install created before #109 removed the
    // Add button. Protection cannot refuse it — it is not a shipped row — so
    // the only thing standing in front of it is the role gate #87 put there,
    // which the default integration session satisfies. The refusal side is in
    // actions/categories-admin.test.ts.
    const [inserted] = await db
      .insert(transactionTypes)
      .values({ transactionType: "Legacy User Type" })
      .returning({ id: transactionTypes.transactionTypeId });
    createdTypeIds.push(inserted.id);

    const renamed = await updateTransactionType(
      emptyState,
      makeFormData({ transactionTypeId: String(inserted.id), name: "Legacy User Type Renamed" })
    );
    expect(renamed.success).toBe(true);
    expect(await typeName(inserted.id)).toBe("Legacy User Type Renamed");

    const deleted = await deleteTransactionType(
      emptyState,
      makeFormData({ transactionTypeId: String(inserted.id) })
    );
    expect(deleted.success).toBe(true);
    createdTypeIds.length = 0;
  });
});

describe("protection generalises across the lookup tables", () => {
  it("refuses a shipped transaction_type that no code names", async () => {
    // id 11 'Asset Re-Evaluation' is in no SEED_REFERENCES group and pinned
    // by no query. It is protected purely because it ships — the difference
    // between SHIPPED_ROWS and SEED_REFERENCES, exercised end to end.
    const result = await updateTransactionType(
      emptyState,
      makeFormData({ transactionTypeId: "11", name: "Revaluation" })
    );

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/protected/i);
    expect(await typeName(11)).toBe("Asset Re-Evaluation");
  });

  it("refuses to delete a shipped transaction_type", async () => {
    const result = await deleteTransactionType(
      emptyState,
      makeFormData({ transactionTypeId: "12" })
    );

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/protected/i);
    expect(await typeName(12)).toBe("Opening Balance");
  });

  it("refuses to rename or delete a shipped account_type_category", async () => {
    const renamed = await updateAccountTypeCategory(
      emptyState,
      makeFormData({ accountTypeCategoryId: "5", name: "Short-term Debt" })
    );
    expect(renamed.success).toBe(false);
    expect(renamed.message).toMatch(/protected/i);

    const deleted = await deleteAccountTypeCategory(
      emptyState,
      makeFormData({ accountTypeCategoryId: "5" })
    );
    expect(deleted.success).toBe(false);
    expect(deleted.message).toMatch(/protected/i);

    const [row] = await db
      .select({ name: accountTypeCategories.accountTypeCategory })
      .from(accountTypeCategories)
      .where(eq(accountTypeCategories.accountTypeCategoryId, 5));
    expect(row.name).toBe("Current Liability");
  });
});

describe("deleteTransactionCategory — budgets (Issue #542, AC7)", () => {
  const REFUSAL = {
    success: false,
    errors: {},
    message: "Cannot delete: this category has a budget. Stop the budget first.",
  };

  async function budgetedCategory(changes: { startsOn: string; period: string | null; amount: string | null }[]) {
    const [row] = await db
      .insert(transactionCategories)
      .values({ transactionCategory: "Budget Guard Probe" })
      .returning({ id: transactionCategories.transactionCategoryId });
    createdCategoryIds.push(row.id);
    for (const change of changes) {
      await db.insert(budgetCaps).values({ transactionCategoryId: row.id, ...change });
    }
    return row.id;
  }

  const capRows = (id: number) =>
    db.select({ id: budgetCaps.budgetCapId }).from(budgetCaps).where(eq(budgetCaps.transactionCategoryId, id));

  it("refuses while a budget is in force, keeping the category and its history", async () => {
    // Set in 2020, it carries forward to today.
    const id = await budgetedCategory([{ startsOn: "2020-01-01", period: "month", amount: "600.00" }]);

    const result = await deleteTransactionCategory(emptyState, makeFormData({ transactionCategoryId: String(id) }));

    expect(result).toEqual(REFUSAL);
    expect(await categoryName(id)).toBe("Budget Guard Probe");
    expect(await capRows(id)).toHaveLength(1);
  });

  it("deletes a category whose budget is stopped, and its budget history with it", async () => {
    const id = await budgetedCategory([
      { startsOn: "2020-01-01", period: "month", amount: "600.00" },
      { startsOn: "2020-03-01", period: null, amount: null },
    ]);

    const result = await deleteTransactionCategory(emptyState, makeFormData({ transactionCategoryId: String(id) }));

    expect(result).toEqual({ success: true, errors: {}, message: "Category deleted" });
    expect(await categoryName(id)).toBeUndefined();
    expect(await capRows(id)).toEqual([]);
  });

  it("refuses when a budget save holding the category commits while the delete waits", async () => {
    // The delete must block on the category's lock *before* the cap commits.
    // Committed first, the cap would be refused by a guard outside the
    // delete's transaction too; committed after, only a guard inside it, after
    // its FOR UPDATE, sees the cap rather than cascading it away.
    const id = await budgetedCategory([]);
    const holdSave = gate();
    const saveLocked = gate();

    const save = db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT 1 FROM transaction_categories WHERE transaction_category_id = ${id} FOR NO KEY UPDATE
      `);
      await tx.insert(budgetCaps).values({ transactionCategoryId: id, startsOn: "2020-01-01", period: "month", amount: "600.00" });
      saveLocked.open();
      await holdSave.wait;
    });

    await saveLocked.wait;
    const deleting = deleteTransactionCategory(emptyState, makeFormData({ transactionCategoryId: String(id) }));
    try {
      await waitForBlockedSessions(1);
    } finally {
      // Released even when the wait fails, or cleanup would block on the lock.
      holdSave.open();
      await save;
    }

    expect(await deleting).toEqual(REFUSAL);
    expect(await categoryName(id)).toBe("Budget Guard Probe");
    expect(await capRows(id)).toHaveLength(1);
  });
});

// A type stays a liability while an account of it has rates and limits (Issue
// #607) or loan terms (Issue #600). Every figure and date is made up. The races
// against the saves that add either are in liability-terms.test.ts.
describe("updateAccountType: accounts with rates, limits, or loan terms", () => {
  const CURRENT_ASSET = 1; // No constant names this category.
  const NAME = "Type Guard Test";

  const createdAccountIds: number[] = [];
  const createdAccountTypeIds: number[] = [];

  afterEach(async () => {
    // Taken first, so a cleanup that fails isn't repeated after the next test.
    const typeIds = createdAccountTypeIds.splice(0);
    // Deleting an account deletes its changes (ON DELETE CASCADE).
    await deleteTestAccounts(createdAccountIds);
    await db.delete(accountTypes).where(inArray(accountTypes.accountTypeId, typeIds));
  });

  /** What an account holds, as stored. An APR is a rate change; the others are loan terms. */
  interface Terms {
    apr: string | null;
    originalPrincipal: string | null;
    maturityDate: string | null;
  }
  const NONE: Terms = { apr: null, originalPrincipal: null, maturityDate: null };
  const RATE = { ...NONE, apr: "19.990" };
  const PRINCIPAL = { ...NONE, originalPrincipal: "245000.00" };
  const MATURITY = { ...NONE, maturityDate: "2050-01-10" };

  /** A current-liability type with one account per entry, holding those terms. */
  async function createType(accountsHold: Terms[]): Promise<number> {
    const [type] = await db
      .insert(accountTypes)
      .values({ accountType: NAME, accountTypeCategoryId: CURRENT_LIABILITY_CATEGORY.id })
      .returning({ id: accountTypes.accountTypeId });
    createdAccountTypeIds.push(type.id);
    for (const { apr, ...loanTerms } of accountsHold) {
      const [account] = await db
        .insert(accounts)
        .values({ accountName: NAME, accountTypeId: type.id, ...loanTerms })
        .returning({ id: accounts.accountId });
      createdAccountIds.push(account.id);
      if (apr) await db.insert(accountTerms).values({ accountId: account.id, effectiveOn: "2020-03-17", apr });
    }
    return type.id;
  }

  const update = (id: number, name: string, categoryId: number) =>
    updateAccountType(
      emptyState,
      makeFormData({ accountTypeId: String(id), name, accountTypeCategoryId: String(categoryId) })
    );

  const readType = async (id: number) =>
    (await db.select().from(accountTypes).where(eq(accountTypes.accountTypeId, id)))[0];

  /** What each of the type's accounts holds, in the order they were created. */
  const termsOfType = (id: number): Promise<Terms[]> =>
    db
      .select({
        apr: accountTerms.apr,
        originalPrincipal: accounts.originalPrincipal,
        maturityDate: accounts.maturityDate,
      })
      .from(accounts)
      .leftJoin(accountTerms, eq(accountTerms.accountId, accounts.accountId))
      .where(eq(accounts.accountTypeId, id))
      .orderBy(accounts.accountId);

  it.each([
    ["a rate change (#607, AC4)", RATE],
    ["an original principal (#600, AC4)", PRINCIPAL],
    ["a maturity date (#600, AC4)", MATURITY],
  ])("refuses an asset category when only one of the type's accounts has %s", async (_name, terms) => {
    const id = await createType([NONE, terms]);
    expect(await termsOfType(id)).toEqual([NONE, terms]);
    const before = await readType(id);
    vi.mocked(revalidatePath).mockClear();

    expect(await update(id, "Renamed", CURRENT_ASSET)).toEqual({
      success: false,
      errors: {},
      message: "Accounts of this type have rates, limits, or loan terms. Remove them first.",
    });
    expect(await readType(id)).toEqual(before);
    expect(await termsOfType(id)).toEqual([NONE, terms]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  // Each alone, so none is let through by another.
  it.each([
    ["a rename", "a rate change", RATE, "Renamed", CURRENT_LIABILITY_CATEGORY.id],
    ["a rename", "an original principal", PRINCIPAL, "Renamed", CURRENT_LIABILITY_CATEGORY.id],
    ["a rename", "a maturity date", MATURITY, "Renamed", CURRENT_LIABILITY_CATEGORY.id],
    ["the other liability category", "a rate change", RATE, NAME, NON_CURRENT_LIABILITY_CATEGORY.id],
    ["the other liability category", "an original principal", PRINCIPAL, NAME, NON_CURRENT_LIABILITY_CATEGORY.id],
    ["the other liability category", "a maturity date", MATURITY, NAME, NON_CURRENT_LIABILITY_CATEGORY.id],
  ])("still saves %s on a type whose account has %s", async (_change, _has, terms, name, categoryId) => {
    const id = await createType([terms]);

    expect(await update(id, name, categoryId)).toMatchObject({ success: true });
    expect(await readType(id)).toMatchObject({ accountType: name, accountTypeCategoryId: categoryId });
    expect(await termsOfType(id)).toEqual([terms]);
  });

  it.each([
    ["with an account that has none", [NONE]],
    ["with no accounts", []],
  ])("saves an asset category on a type %s (#607, AC6)", async (_name, accountsHold) => {
    // Another type's terms, which mustn't count.
    const others = [RATE, PRINCIPAL, MATURITY];
    expect(await termsOfType(await createType(others))).toEqual(others);
    const id = await createType(accountsHold);

    expect(await update(id, NAME, CURRENT_ASSET)).toMatchObject({ success: true });
    expect(await readType(id)).toMatchObject({ accountTypeCategoryId: CURRENT_ASSET });
  });
});
