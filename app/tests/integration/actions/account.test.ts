import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { accounts, accountBalanceHistory, accountTerms, accountTypes, auditLog, transactions } from "@/drizzle/schema";
import { and, eq, gt } from "drizzle-orm";

// Actions under test
import { createAccount, updateAccount, deleteAccount } from "@/lib/actions/account";
import { deleteLiabilityTerms } from "@/lib/actions/liability-terms";
import { CURRENT_LIABILITY_CATEGORY, NON_CURRENT_LIABILITY_CATEGORY } from "@/lib/constants/reference-ids";
import { deleteTestAccounts, deleteTestAccountsNamed } from "../account-cleanup";
import { maxAuditId } from "../audit-watermark";

// Helpers to build FormData from a plain object
function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) {
    fd.append(key, val);
  }
  return fd;
}

const emptyState = { success: false, errors: {}, message: "" };

// Track account IDs created during tests so we can clean them up
const createdAccountIds: number[] = [];
const createdTypeIds: number[] = [];

afterEach(async () => {
  await deleteTestAccounts(createdAccountIds);

  // After the accounts that use them.
  for (const id of createdTypeIds) await db.delete(accountTypes).where(eq(accountTypes.accountTypeId, id));
  createdTypeIds.length = 0;
});

const CURRENT_ASSET = 1; // No constant names this category.

async function createType(accountType: string, accountTypeCategoryId: number): Promise<number> {
  const [row] = await db
    .insert(accountTypes)
    .values({ accountType, accountTypeCategoryId })
    .returning({ id: accountTypes.accountTypeId });
  createdTypeIds.push(row.id);
  return row.id;
}

const readAccount = async (accountId: number) =>
  (await db.select().from(accounts).where(eq(accounts.accountId, accountId)))[0];

// ─── createAccount ────────────────────────────────────────────────────────────

describe("createAccount", () => {
  it("creates an account with valid minimal input", async () => {
    const fd = makeFormData({ accountName: "Test Checking", accountTypeId: "1" });
    const result = await createAccount(emptyState, fd);

    expect(result.success).toBe(true);
    expect(result.message).toMatch(/created/i);

    // Verify the row exists in the DB
    const rows = await db
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.accountName, "Test Checking"));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    createdAccountIds.push(...rows.map((r) => r.accountId));
  });

  it("creates an account with an initial balance (produces balance history)", async () => {
    const fd = makeFormData({
      accountName: "Test Savings",
      accountTypeId: "1",
      openedDate: "2020-01-01",
      initialBalance: "5000.00",
    });
    const result = await createAccount(emptyState, fd);
    expect(result.success).toBe(true);

    const rows = await db
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.accountName, "Test Savings"));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const accountId = rows[0].accountId;
    createdAccountIds.push(accountId);

    // Balance history should have been built
    const history = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, accountId));
    expect(history.length).toBeGreaterThan(0);
  });

  it("returns validation errors for empty account name", async () => {
    const fd = makeFormData({ accountName: "", accountTypeId: "1" });
    const result = await createAccount(emptyState, fd);

    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("accountName");
  });

  // The DB backstop for the above (issue #147): even a direct insert bypassing
  // validation is rejected by the non-blank CHECK constraint (Postgres 23514).
  it("rejects a direct insert with an empty account name", async () => {
    await expect(
      db.insert(accounts).values({ accountName: "", accountTypeId: 1 })
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  it("returns error for invalid accountTypeId", async () => {
    const fd = makeFormData({ accountName: "Test", accountTypeId: "0" });
    const result = await createAccount(emptyState, fd);

    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("accountTypeId");
  });

  it("persists liquidityClass when explicitly provided (override)", async () => {
    const fd = makeFormData({
      accountName: "Liq Override",
      accountTypeId: "1",
      liquidityClass: "illiquid",
    });
    const result = await createAccount(emptyState, fd);
    expect(result.success).toBe(true);

    const rows = await db
      .select({
        accountId: accounts.accountId,
        liquidityClass: accounts.liquidityClass,
      })
      .from(accounts)
      .where(eq(accounts.accountName, "Liq Override"));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].liquidityClass).toBe("illiquid");
    createdAccountIds.push(...rows.map((r) => r.accountId));
  });

  it("stores null when liquidityClass is omitted (inherits from type)", async () => {
    const fd = makeFormData({
      accountName: "Liq Inherit",
      accountTypeId: "1",
    });
    const result = await createAccount(emptyState, fd);
    expect(result.success).toBe(true);

    const rows = await db
      .select({
        accountId: accounts.accountId,
        liquidityClass: accounts.liquidityClass,
      })
      .from(accounts)
      .where(eq(accounts.accountName, "Liq Inherit"));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].liquidityClass).toBeNull();
    createdAccountIds.push(...rows.map((r) => r.accountId));
  });
});

// ─── updateAccount ────────────────────────────────────────────────────────────

describe("updateAccount", () => {
  let testAccountId: number;

  beforeEach(async () => {
    const [inserted] = await db
      .insert(accounts)
      .values({ accountName: "Update Test", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    testAccountId = inserted.accountId;
    createdAccountIds.push(testAccountId);
  });

  it("updates account name successfully", async () => {
    const fd = makeFormData({
      accountId: String(testAccountId),
      accountName: "Renamed Account",
      accountTypeId: "1",
    });
    const result = await updateAccount(emptyState, fd);

    expect(result.success).toBe(true);

    const rows = await db
      .select({ accountName: accounts.accountName })
      .from(accounts)
      .where(eq(accounts.accountId, testAccountId));
    expect(rows[0].accountName).toBe("Renamed Account");
  });

  it("returns error for invalid (zero) accountId", async () => {
    const fd = makeFormData({
      accountId: "0",
      accountName: "Irrelevant",
      accountTypeId: "1",
    });
    const result = await updateAccount(emptyState, fd);

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/invalid/i);
  });

  it("returns validation errors for empty account name", async () => {
    const fd = makeFormData({
      accountId: String(testAccountId),
      accountName: "",
      accountTypeId: "1",
    });
    const result = await updateAccount(emptyState, fd);

    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("accountName");
  });

  it("round-trips liquidityClass (null → set → change → null)", async () => {
    const readLiquidity = async () => {
      const rows = await db
        .select({ liquidityClass: accounts.liquidityClass })
        .from(accounts)
        .where(eq(accounts.accountId, testAccountId));
      return rows[0]?.liquidityClass ?? null;
    };

    // Initial state: null (inherit)
    expect(await readLiquidity()).toBeNull();

    // Set to 'illiquid'
    let result = await updateAccount(
      emptyState,
      makeFormData({
        accountId: String(testAccountId),
        accountName: "Update Test",
        accountTypeId: "1",
        liquidityClass: "illiquid",
      })
    );
    expect(result.success).toBe(true);
    expect(await readLiquidity()).toBe("illiquid");

    // Change to 'semi_liquid'
    result = await updateAccount(
      emptyState,
      makeFormData({
        accountId: String(testAccountId),
        accountName: "Update Test",
        accountTypeId: "1",
        liquidityClass: "semi_liquid",
      })
    );
    expect(result.success).toBe(true);
    expect(await readLiquidity()).toBe("semi_liquid");

    // Clear back to null (omitted → coerced to null by action)
    result = await updateAccount(
      emptyState,
      makeFormData({
        accountId: String(testAccountId),
        accountName: "Update Test",
        accountTypeId: "1",
      })
    );
    expect(result.success).toBe(true);
    expect(await readLiquidity()).toBeNull();
  });
});

// Issue #607: an account with rates and limits stays a liability, and its dates
// keep every change between them. Every figure and date is made up. The races
// against a rate change are in liability-terms.test.ts.
describe("updateAccount: an account with rates and limits", () => {
  const REMOVE_FIRST = { success: false, errors: {}, message: "Remove this account's rates and limits first." };
  const OPENED_LATE = "Opened date can't be after the first rate change, on 2020-03-17.";
  const CLOSED_EARLY = "Closed date can't be before the last rate change, on 2020-09-14.";
  const dateRefusal = (errors: Record<string, string[]>) => ({ success: false, errors, message: "Validation failed" });

  let cardType: number;
  let loanType: number;
  let assetType: number;
  let card: number;

  /** A card open through 2020, with a change on each of the given dates. */
  async function createCard(changes: string[]): Promise<number> {
    const [row] = await db
      .insert(accounts)
      .values({ accountName: "Guard Test", accountTypeId: cardType, openedDate: "2020-01-10", closedDate: "2020-12-20" })
      .returning({ id: accounts.accountId });
    createdAccountIds.push(row.id);
    for (const effectiveOn of changes) {
      await db.insert(accountTerms).values({ accountId: row.id, effectiveOn, apr: "19.990" });
    }
    return row.id;
  }

  /** Saves the account form as createCard() left the account, but for `fields`. */
  const update = (accountId: number, fields: Record<string, string>) =>
    updateAccount(
      emptyState,
      makeFormData({
        accountId: String(accountId),
        accountName: "Guard Test",
        accountTypeId: String(cardType),
        openedDate: "2020-01-10",
        closedDate: "2020-12-20",
        ...fields,
      })
    );

  const changesOf = (accountId: number) =>
    db
      .select({ id: accountTerms.accountTermId, effectiveOn: accountTerms.effectiveOn })
      .from(accountTerms)
      .where(eq(accountTerms.accountId, accountId))
      .orderBy(accountTerms.effectiveOn);

  /** Asserts that the save is refused with `refusal`, changes nothing, and refreshes the edit page. */
  async function expectRefused(fields: Record<string, string>, refusal: object) {
    expect((await changesOf(card)).map((c) => c.effectiveOn)).toEqual(["2020-03-17", "2020-09-14"]);
    const before = await readAccount(card);
    vi.mocked(revalidatePath).mockClear();

    expect(await update(card, fields)).toEqual(refusal);
    expect(await readAccount(card)).toEqual(before);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([[`/accounts/${card}/edit`]]);
  }

  beforeEach(async () => {
    cardType = await createType("Guard Test - Card", CURRENT_LIABILITY_CATEGORY.id);
    loanType = await createType("Guard Test - Loan", NON_CURRENT_LIABILITY_CATEGORY.id);
    assetType = await createType("Guard Test - Asset", CURRENT_ASSET);
    card = await createCard(["2020-03-17", "2020-09-14"]);
  });

  it("refuses a type that isn't a liability until the changes are deleted (AC1)", async () => {
    await expectRefused({ accountTypeId: String(assetType) }, REMOVE_FIRST);
    // Alone, even when a date is wrong too.
    await expectRefused({ accountTypeId: String(assetType), openedDate: "2020-03-18" }, REMOVE_FIRST);

    for (const { id } of await changesOf(card)) {
      const deleted = await deleteLiabilityTerms(emptyState, makeFormData({ accountTermId: String(id) }));
      expect(deleted).toMatchObject({ success: true });
    }
    expect(await update(card, { accountTypeId: String(assetType) })).toMatchObject({ success: true });
    expect(await readAccount(card)).toMatchObject({ accountTypeId: assetType });
  });

  it("refuses an opened date after the first change, and allows its own date (AC2)", async () => {
    await expectRefused({ openedDate: "2020-03-18" }, dateRefusal({ openedDate: [OPENED_LATE] }));

    expect(await update(card, { openedDate: "2020-03-17" })).toMatchObject({ success: true });
    expect(await readAccount(card)).toMatchObject({ openedDate: "2020-03-17" });
  });

  it("refuses a closed date before the last change, and allows its own date (AC3)", async () => {
    await expectRefused({ closedDate: "2020-09-13" }, dateRefusal({ closedDate: [CLOSED_EARLY] }));

    expect(await update(card, { closedDate: "2020-09-14" })).toMatchObject({ success: true });
    expect(await readAccount(card)).toMatchObject({ closedDate: "2020-09-14" });
  });

  it("returns both errors when both dates are wrong (AC2, AC3)", async () => {
    await expectRefused(
      { openedDate: "2020-03-18", closedDate: "2020-09-13" },
      dateRefusal({ openedDate: [OPENED_LATE], closedDate: [CLOSED_EARLY] })
    );
  });

  // Each alone, so none is let through by another.
  it.each([
    ["a rename", () => ({ accountName: "Renamed" }), () => ({ accountName: "Renamed" })],
    ["another liability type", () => ({ accountTypeId: String(loanType) }), () => ({ accountTypeId: loanType })],
    ["an empty opened date", () => ({ openedDate: "" }), () => ({ openedDate: null })],
    ["an empty closed date", () => ({ closedDate: "" }), () => ({ closedDate: null })],
  ])("still saves %s (AC6)", async (_name, fields, stored) => {
    const before = await readAccount(card);

    expect(await update(card, fields())).toMatchObject({ success: true });
    expect(await readAccount(card)).toEqual({ ...before, ...stored() });
    expect(await changesOf(card)).toHaveLength(2);
  });

  it.each([
    ["type", () => ({ accountTypeId: String(assetType) }), () => ({ accountTypeId: assetType })],
    ["opened date", () => ({ openedDate: "2020-12-01" }), () => ({ openedDate: "2020-12-01" })],
    ["closed date", () => ({ closedDate: "2020-01-11" }), () => ({ closedDate: "2020-01-11" })],
  ])("saves any %s on an account with none (AC6)", async (_name, fields, stored) => {
    const bare = await createCard([]);

    expect(await update(bare, fields())).toMatchObject({ success: true });
    expect(await readAccount(bare)).toMatchObject(stored());
  });
});

// Issue #600: a loan's original principal and maturity date, kept on liability
// accounts only. Every figure and date is made up.
describe("loan terms", () => {
  const NAME = "Loan Terms Test";
  const POSTED = { originalPrincipal: "245000", maturityDate: "2050-01-10" };
  const SAVED = { originalPrincipal: "245000.00", maturityDate: "2050-01-10" };
  const NONE = { originalPrincipal: null, maturityDate: null };

  let cardType: number;
  let loanType: number;
  let assetType: number;

  beforeEach(async () => {
    // create() finds its account by name, so a killed run's must be gone.
    await deleteTestAccountsNamed(NAME);
    cardType = await createType(`${NAME} - Card`, CURRENT_LIABILITY_CATEGORY.id);
    loanType = await createType(`${NAME} - Loan`, NON_CURRENT_LIABILITY_CATEGORY.id);
    assetType = await createType(`${NAME} - Asset`, CURRENT_ASSET);
  });

  const form = (typeId: number, fields: Record<string, string>) => ({
    accountName: NAME,
    accountTypeId: String(typeId),
    openedDate: "2020-01-10",
    ...fields,
  });

  /** Creates an account through the action, and returns it as stored. */
  async function create(typeId: number, fields: Record<string, string>) {
    expect(await createAccount(emptyState, makeFormData(form(typeId, fields)))).toMatchObject({ success: true });
    const [row] = await db.select().from(accounts).where(eq(accounts.accountName, NAME));
    createdAccountIds.push(row.accountId);
    return row;
  }

  /** A loan with both terms, checked here so a test that they're kept or cleared has some. */
  async function createLoan() {
    const loan = await create(loanType, POSTED);
    expect(loan).toMatchObject(SAVED);
    return loan;
  }

  const update = (accountId: number, typeId: number, fields: Record<string, string>) =>
    updateAccount(emptyState, makeFormData({ accountId: String(accountId), ...form(typeId, fields) }));

  it.each([
    ["a current liability", () => cardType],
    ["a non-current liability", () => loanType],
  ])("saves both on %s, new or edited (AC1)", async (_name, typeId) => {
    const { accountId, ...created } = await create(typeId(), POSTED);
    expect(created).toMatchObject(SAVED);

    const edit = { originalPrincipal: "7500.50", maturityDate: "2030-06-01" };
    expect(await update(accountId, typeId(), edit)).toMatchObject({ success: true });
    expect(await readAccount(accountId)).toMatchObject(edit);
  });

  it.each([
    ["the principal", { originalPrincipal: "245000" }, { ...NONE, originalPrincipal: "245000.00" }],
    ["the maturity date", { maturityDate: "2050-01-10" }, { ...NONE, maturityDate: "2050-01-10" }],
  ])("saves %s alone, and an edit with the other empty clears it (AC1)", async (_name, posted, saved) => {
    const alone = await create(loanType, posted);
    expect(alone).toMatchObject(saved);

    expect(await update(alone.accountId, loanType, POSTED)).toMatchObject({ success: true });
    expect(await readAccount(alone.accountId)).toMatchObject(SAVED);
    expect(
      await update(alone.accountId, loanType, { originalPrincipal: "", maturityDate: "", ...posted })
    ).toMatchObject({ success: true });
    expect(await readAccount(alone.accountId)).toMatchObject(saved);
  });

  it("ignores both on an asset, new or edited (AC1)", async () => {
    const asset = await create(assetType, POSTED);
    expect(asset).toMatchObject(NONE);

    expect(await update(asset.accountId, assetType, POSTED)).toMatchObject({ success: true });
    expect(await readAccount(asset.accountId)).toEqual(asset);
  });

  it("refuses a maturity date on the opened date, and saves nothing (AC2)", async () => {
    const refusal = {
      success: false,
      errors: { maturityDate: ["Maturity date must be after the opened date"] },
      message: "Validation failed",
    };
    const fields = { ...POSTED, maturityDate: "2020-01-10" };
    expect(await createAccount(emptyState, makeFormData(form(loanType, fields)))).toEqual(refusal);
    expect(await db.select().from(accounts).where(eq(accounts.accountName, NAME))).toEqual([]);

    const loan = await createLoan();
    expect(await update(loan.accountId, loanType, fields)).toEqual(refusal);
    expect(await readAccount(loan.accountId)).toEqual(loan);
  });

  // The backstop for the above: a direct insert that skips validation.
  it.each([
    ["a principal of zero", { originalPrincipal: "0" }, "accounts_original_principal_positive"],
    ["a maturity on the opened date", { maturityDate: "2020-01-10" }, "accounts_maturity_after_opened"],
  ])("rejects a direct insert with %s (AC2)", async (_name, fields, constraint) => {
    await expect(
      db.insert(accounts).values({ accountName: NAME, accountTypeId: loanType, openedDate: "2020-01-10", ...fields })
    ).rejects.toMatchObject({ cause: { code: "23514", constraint } });
  });

  it("clears both when the type stops being a liability, and the audit log keeps them (AC3)", async () => {
    const loan = await createLoan();
    const watermark = await maxAuditId();

    // Posted all the same, as by a form submitted before it hydrates.
    expect(await update(loan.accountId, assetType, POSTED)).toMatchObject({ success: true });
    expect(await readAccount(loan.accountId)).toEqual({ ...loan, accountTypeId: assetType, ...NONE });

    const rows = await db
      .select({ before: auditLog.beforeData, after: auditLog.afterData })
      .from(auditLog)
      .where(
        and(
          gt(auditLog.auditId, watermark),
          eq(auditLog.tableName, "accounts"),
          eq(auditLog.rowPk, String(loan.accountId))
        )
      );
    expect(rows).toEqual([
      {
        before: expect.objectContaining({ original_principal: 245000, maturity_date: "2050-01-10" }),
        after: expect.objectContaining({ original_principal: null, maturity_date: null }),
      },
    ]);
  });

  it("keeps both when the type changes to another liability (AC3)", async () => {
    const loan = await createLoan();
    expect(await update(loan.accountId, cardType, POSTED)).toMatchObject({ success: true });
    expect(await readAccount(loan.accountId)).toEqual({ ...loan, accountTypeId: cardType });
  });

  it("keeps both on an accepted save of a loan with rates and limits (AC3)", async () => {
    const loan = await createLoan();
    await db.insert(accountTerms).values({ accountId: loan.accountId, effectiveOn: "2020-03-17", apr: "6.500" });

    expect(await update(loan.accountId, cardType, POSTED)).toMatchObject({ success: true });
    expect(await readAccount(loan.accountId)).toEqual({ ...loan, accountTypeId: cardType });
  });

  it("is still refused first while the account has rates and limits, and clears nothing (AC3)", async () => {
    const loan = await createLoan();
    await db.insert(accountTerms).values({ accountId: loan.accountId, effectiveOn: "2020-03-17", apr: "6.500" });

    expect(await update(loan.accountId, assetType, {})).toEqual({
      success: false,
      errors: {},
      message: "Remove this account's rates and limits first.",
    });
    expect(await readAccount(loan.accountId)).toEqual(loan);
  });

  it("fails as before for a type that doesn't exist", async () => {
    expect(await createAccount(emptyState, makeFormData(form(2147483647, POSTED)))).toMatchObject({
      success: false,
      errors: {},
      message: "Failed to create account. Please try again.",
    });
    expect(await db.select().from(accounts).where(eq(accounts.accountName, NAME))).toEqual([]);
  });
});

// ─── deleteAccount ────────────────────────────────────────────────────────────

describe("deleteAccount", () => {
  it("deletes an account that has no transactions", async () => {
    const [inserted] = await db
      .insert(accounts)
      .values({ accountName: "Delete Me", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    const accountId = inserted.accountId;

    const fd = makeFormData({ accountId: String(accountId) });

    // deleteAccount calls redirect() on success — catch the redirect error
    try {
      await deleteAccount(emptyState, fd);
    } catch {
      // Next.js redirect() throws internally; this is expected on success
    }

    const rows = await db
      .select()
      .from(accounts)
      .where(eq(accounts.accountId, accountId));
    expect(rows.length).toBe(0);
  });

  it("blocks deletion when account has transactions", async () => {
    // We reference an existing seeded account that has transactions in the
    // Finances_Test DB. Account ID 1 is expected to exist from the seed data.
    // If it has transactions, deletion should be blocked.
    const [inserted] = await db
      .insert(accounts)
      .values({ accountName: "Has Transactions", accountTypeId: 1 })
      .returning({ accountId: accounts.accountId });
    const accountId = inserted.accountId;
    createdAccountIds.push(accountId);

    // Insert a transaction referencing this account to block deletion
    const [txn] = await db
      .insert(transactions)
      .values({
        transactionDescription: "Blocker",
        transactionDate: "2024-01-01",
        accountId,
        amount: "10.00",
        transactionTypeId: 1,
        transactionCategoryId: 1,
      })
      .returning({ transactionId: transactions.transactionId });

    const fd = makeFormData({ accountId: String(accountId) });
    const result = await deleteAccount(emptyState, fd);

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/transactions/i);

    // Clean up transaction manually
    await db.delete(transactions).where(eq(transactions.transactionId, txn.transactionId));
  });

  it("returns error for invalid (zero) accountId", async () => {
    const fd = makeFormData({ accountId: "0" });
    const result = await deleteAccount(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/invalid/i);
  });

  // Issue #179. A non-integer ID passed the old `!id || id <= 0` guard and hit
  // the in-use pre-check, which ran outside the try — so Postgres' 22P02 left
  // the action as an unhandled throw instead of an ActionState. Held here as
  // well as in validation-contract.test.ts so the anchor survives a change to
  // that file's registry.
  it("returns a validation error for a non-integer accountId", async () => {
    const result = await deleteAccount(emptyState, makeFormData({ accountId: "1.5" }));
    expect(result).toEqual({
      success: false,
      errors: {},
      message: "Invalid account ID",
    });
  });
});
