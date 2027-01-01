import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, accountTerms, accountTypes } from "@/drizzle/schema";
import { createAccount as createAccountAction, updateAccount } from "@/lib/actions/account";
import { updateAccountType } from "@/lib/actions/categories";
import { deleteLiabilityTerms, saveLiabilityTerms } from "@/lib/actions/liability-terms";
import { CURRENT_LIABILITY_CATEGORY } from "@/lib/constants/reference-ids";
import { termsInForceOn } from "@/lib/queries/liability-terms";
import type { ActionState } from "@/lib/actions/utils";
import { deleteTestAccounts } from "../account-cleanup";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

// Issue #597: saveLiabilityTerms' inserts and edits, the dates a change may
// take, and deleteLiabilityTerms. The actions run against Finances_Test with
// the session vitest-setup.ts installs. Every account here is created by the
// test, and every figure and date is made up.

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability
const CATEGORY_CURRENT_ASSET = 1;

const DELETED = "This account was deleted. Reload the page.";
const NOT_A_LIABILITY = "Only liability accounts have rates and limits.";
const REMOVE_FIRST = "Remove this account's rates and limits first.";
const TYPE_IN_USE = "Accounts of this type have rates, limits, or loan terms. Remove them first.";

const REMOVED: ActionState = {
  success: false,
  errors: {},
  message: "This change was removed. Reload to see the current history.",
};

const EMPTY_FIRST: ActionState = { success: false, errors: {}, message: "Enter an APR or a credit limit." };

const emptyState: ActionState = { success: false, errors: {}, message: "" };

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) fd.append(key, val);
  return fd;
}

let createdAccountIds: number[];
let createdTypeIds: number[];
let card: number;

async function createAccount(
  name: string,
  accountTypeId: number,
  dates: { openedDate?: string; closedDate?: string } = {}
): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId, ...dates })
    .returning({ accountId: accounts.accountId });
  createdAccountIds.push(row.accountId);
  return row.accountId;
}

const save = (accountId: number, fields: Record<string, string>) =>
  saveLiabilityTerms(emptyState, makeFormData({ accountId: String(accountId), effectiveOn: "2020-03-17", ...fields }));

const edit = (accountId: number, loadedTermId: number, fields: Record<string, string>) =>
  save(accountId, { loadedTermId: String(loadedTermId), ...fields });

const remove = (accountTermId: number) =>
  deleteLiabilityTerms(emptyState, makeFormData({ accountTermId: String(accountTermId) }));

/** Stores a change directly, past the action's checks, and returns its id. */
async function addChange(
  accountId: number,
  effectiveOn: string,
  apr: string | null,
  creditLimit: string | null
): Promise<number> {
  const [row] = await db
    .insert(accountTerms)
    .values({ accountId, effectiveOn, apr, creditLimit })
    .returning({ id: accountTerms.accountTermId });
  return row.id;
}

/** The account's changes as stored, oldest first. */
const changesOf = (accountId: number) =>
  db
    .select({ effectiveOn: accountTerms.effectiveOn, apr: accountTerms.apr, creditLimit: accountTerms.creditLimit })
    .from(accountTerms)
    .where(eq(accountTerms.accountId, accountId))
    .orderBy(accountTerms.effectiveOn);

beforeEach(async () => {
  // Nothing seeds account_terms, so anything in it is a killed run's or a dev
  // server's.
  await db.delete(accountTerms);
  createdAccountIds = [];
  createdTypeIds = [];
  card = await createAccount("Terms Action Test - Card", TYPE_CREDIT_CARD);
});

afterEach(async () => {
  // The createAccount action returns no id, so its accounts are found by their type.
  const typed = await db
    .select({ id: accounts.accountId })
    .from(accounts)
    .where(inArray(accounts.accountTypeId, createdTypeIds));
  createdAccountIds.push(...typed.map((row) => row.id));
  // Deleting an account deletes its changes (ON DELETE CASCADE).
  await deleteTestAccounts(createdAccountIds);
  // After the accounts that use them.
  await db.delete(accountTypes).where(inArray(accountTypes.accountTypeId, createdTypeIds));
});

describe("saveLiabilityTerms: inserts", () => {
  it("saves an APR and a credit limit together", async () => {
    expect(await save(card, { apr: "19.99", creditLimit: "4000" })).toEqual({
      success: true,
      errors: {},
      message: "Rate change saved",
    });
    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" }]);
  });

  // Each on its own card, so each is a first change, which is refused only when both values are empty.
  it("saves an APR alone, and a credit limit alone, as a first change, leaving the other not set", async () => {
    const other = await createAccount("Terms Action Test - Other card", TYPE_CREDIT_CARD);

    expect(await save(card, { apr: "21.49", creditLimit: "" })).toMatchObject({ success: true });
    expect(await save(other, { apr: "", creditLimit: "6500.50" })).toMatchObject({ success: true });

    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-03-17", apr: "21.490", creditLimit: null }]);
    expect(await changesOf(other)).toEqual([{ effectiveOn: "2020-03-17", apr: null, creditLimit: "6500.50" }]);
  });

  it("returns field errors without writing when a value is malformed", async () => {
    const result = await save(card, { apr: "100.5", creditLimit: "0" });
    expect(result.success).toBe(false);
    expect(result.message).toBe("Validation failed");
    expect(Object.keys(result.errors).sort()).toEqual(["apr", "creditLimit"]);
    expect(await changesOf(card)).toEqual([]);
  });
});

describe("saveLiabilityTerms: refusals (AC4)", () => {
  it("refuses an account that isn't a liability", async () => {
    const checking = await createAccount("Terms Action Test - Checking", TYPE_CHECKING);

    expect(await save(checking, { apr: "19.99" })).toEqual({
      success: false,
      errors: {},
      message: NOT_A_LIABILITY,
    });
    expect(await changesOf(checking)).toEqual([]);
  });

  it("refuses an account that no longer exists", async () => {
    await db.delete(accounts).where(eq(accounts.accountId, card));

    expect(await save(card, { apr: "19.99" })).toEqual({ success: false, errors: {}, message: DELETED });
  });

  // The one test for the account lock: without FOR NO KEY UPDATE, the save
  // reads the account before the delete commits, and its insert then fails the
  // foreign key, which returns the generic failure instead.
  it("refuses an account deleted while the save waits on its lock", async () => {
    const release = gate();
    const deleted = gate();
    const session = db.transaction(async (tx) => {
      try {
        await tx.delete(accounts).where(eq(accounts.accountId, card));
      } finally {
        deleted.open();
      }
      await release.wait;
    });
    session.catch(() => {});
    await deleted.wait;

    const pending = save(card, { apr: "19.99" });
    try {
      await waitForBlockedSessions(1);
    } finally {
      // Released even when the wait fails, or cleanup would block on the lock.
      release.open();
      await session;
    }

    expect(await pending).toEqual({ success: false, errors: {}, message: DELETED });
    expect(await changesOf(card)).toEqual([]);
  });
});

/** The database's today, and days from it, as YYYY-MM-DD: the window is read in SQL. */
async function databaseDays(): Promise<{ today: string; tomorrow: string; nextMonth: string }> {
  const result = await db.execute<{ today: string; tomorrow: string; next_month: string }>(sql`
    SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS today,
           to_char(CURRENT_DATE + 1, 'YYYY-MM-DD') AS tomorrow,
           to_char(CURRENT_DATE + 30, 'YYYY-MM-DD') AS next_month
  `);
  const { today, tomorrow, next_month } = result.rows[0];
  return { today, tomorrow, nextMonth: next_month };
}

/**
 * For the tests that read today: databaseDays() and the save each read
 * CURRENT_DATE, so a run that crosses midnight can see two days. It reruns
 * once, with fresh dates.
 */
const CROSSES_MIDNIGHT = { retry: 1 };

/** A refusal on the date, as a field error that's also the message. */
const dateRefusal = (message: string): ActionState => ({ success: false, errors: { effectiveOn: [message] }, message });

describe("saveLiabilityTerms: the dates a change may take (AC2)", () => {
  it("saves a date from the opened date through the closed date, and refuses one past either", async () => {
    const closed = await createAccount("Terms Action Test - Closed", TYPE_CREDIT_CARD, {
      openedDate: "2020-01-10",
      closedDate: "2020-12-20",
    });
    const refusal = dateRefusal("Effective from must be from 2020-01-10 through 2020-12-20.");

    for (const effectiveOn of ["2020-06-15", "2020-01-10", "2020-12-20"]) {
      expect(await save(closed, { effectiveOn, apr: "19.99" })).toMatchObject({ success: true });
    }
    expect(await save(closed, { effectiveOn: "2020-01-09", apr: "19.99" })).toEqual(refusal);
    expect(await save(closed, { effectiveOn: "2020-12-21", apr: "19.99" })).toEqual(refusal);

    expect((await changesOf(closed)).map((c) => c.effectiveOn)).toEqual(["2020-01-10", "2020-06-15", "2020-12-20"]);
  });

  it("ends an open account's window today", CROSSES_MIDNIGHT, async () => {
    const { today, tomorrow } = await databaseDays();
    const open = await createAccount("Terms Action Test - Open", TYPE_CREDIT_CARD, { openedDate: "2020-01-10" });

    expect(await save(open, { effectiveOn: today, apr: "19.99" })).toMatchObject({ success: true });
    expect(await save(open, { effectiveOn: tomorrow, apr: "19.99" })).toEqual(
      dateRefusal(`Effective from must be from 2020-01-10 through ${today}.`)
    );
    expect((await changesOf(open)).map((c) => c.effectiveOn)).toEqual([today]);
  });

  it("ends the window today when the closed date is later", CROSSES_MIDNIGHT, async () => {
    const { today, tomorrow, nextMonth } = await databaseDays();
    const closing = await createAccount("Terms Action Test - Closing", TYPE_CREDIT_CARD, {
      openedDate: "2020-01-10",
      closedDate: nextMonth,
    });

    expect(await save(closing, { effectiveOn: today, apr: "19.99" })).toMatchObject({ success: true });
    expect(await save(closing, { effectiveOn: tomorrow, apr: "19.99" })).toEqual(
      dateRefusal(`Effective from must be from 2020-01-10 through ${today}.`)
    );
  });

  it("takes any earlier date without an opened date", CROSSES_MIDNIGHT, async () => {
    const { today, tomorrow } = await databaseDays();

    expect(await save(card, { effectiveOn: "1999-05-17", apr: "19.99" })).toMatchObject({ success: true });
    expect(await save(card, { effectiveOn: tomorrow, apr: "19.99" })).toEqual(
      dateRefusal(`Effective from can't be after ${today}.`)
    );

    const closed = await createAccount("Terms Action Test - Closed", TYPE_CREDIT_CARD, { closedDate: "2020-12-20" });
    expect(await save(closed, { effectiveOn: "2020-12-21", apr: "19.99" })).toEqual(
      dateRefusal("Effective from can't be after 2020-12-20.")
    );
  });

  it("refuses every date when the opened date is after the closed date or today", async () => {
    const { nextMonth } = await databaseDays();
    const reversed = await createAccount("Terms Action Test - Reversed", TYPE_CREDIT_CARD, {
      openedDate: "2020-12-20",
      closedDate: "2020-01-10",
    });
    const future = await createAccount("Terms Action Test - Future", TYPE_CREDIT_CARD, { openedDate: nextMonth });

    for (const effectiveOn of ["2020-01-10", "2020-06-15", "2020-12-20"]) {
      expect(await save(reversed, { effectiveOn, apr: "19.99" })).toEqual(
        dateRefusal("No date fits: this account's opened date, 2020-12-20, is after its closed date or today.")
      );
    }
    expect(await save(future, { effectiveOn: nextMonth, apr: "19.99" })).toEqual(
      dateRefusal(`No date fits: this account's opened date, ${nextMonth}, is after its closed date or today.`)
    );
    expect(await changesOf(reversed)).toEqual([]);
    expect(await changesOf(future)).toEqual([]);
  });
});

describe("saveLiabilityTerms: a taken date (AC3)", () => {
  const TAKEN: ActionState = {
    success: false,
    errors: {},
    message: "There's already a change on 2020-03-17. Edit that one instead.",
  };

  it("refuses a second change on a date, with equal values and with different ones", async () => {
    expect(await save(card, { apr: "19.99", creditLimit: "4000" })).toMatchObject({ success: true });

    expect(await save(card, { apr: "19.99", creditLimit: "4000" })).toEqual(TAKEN);
    expect(await save(card, { apr: "22.49", creditLimit: "" })).toEqual(TAKEN);

    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" }]);
  });

  it("saves the same date on another account", async () => {
    const other = await createAccount("Terms Action Test - Other card", TYPE_CREDIT_CARD);
    expect(await save(card, { apr: "19.99" })).toMatchObject({ success: true });

    expect(await save(other, { apr: "19.99" })).toMatchObject({ success: true });
    expect(await changesOf(other)).toEqual([{ effectiveOn: "2020-03-17", apr: "19.990", creditLimit: null }]);
  });
});

describe("deleteLiabilityTerms (AC9)", () => {
  it("deletes one change and keeps the others", async () => {
    const rows = await db
      .insert(accountTerms)
      .values([
        { accountId: card, effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" },
        { accountId: card, effectiveOn: "2020-07-09", apr: "21.490", creditLimit: "4000.00" },
        { accountId: card, effectiveOn: "2020-11-23", apr: "21.490", creditLimit: "6500.00" },
      ])
      .returning({ id: accountTerms.accountTermId });
    expect((await changesOf(card)).map((c) => c.effectiveOn)).toEqual(["2020-03-17", "2020-07-09", "2020-11-23"]);

    expect(await remove(rows[1].id)).toEqual({ success: true, errors: {}, message: "Rate change deleted" });
    expect(await changesOf(card)).toEqual([
      { effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" },
      { effectiveOn: "2020-11-23", apr: "21.490", creditLimit: "6500.00" },
    ]);
  });

  it("refuses a change that's already gone", async () => {
    const [row] = await db
      .insert(accountTerms)
      .values({ accountId: card, effectiveOn: "2020-03-17", apr: "19.990" })
      .returning({ id: accountTerms.accountTermId });
    await db.delete(accountTerms).where(eq(accountTerms.accountTermId, row.id));

    expect(await remove(row.id)).toEqual(REMOVED);
  });
});

describe("saveLiabilityTerms: edits (AC5)", () => {
  it("rewrites the loaded change, its date included, and frees the old date", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");

    expect(await edit(card, id, { effectiveOn: "2020-05-09", apr: "22.49", creditLimit: "6500.50" })).toEqual({
      success: true,
      errors: {},
      message: "Rate change saved",
    });
    expect(await db.select().from(accountTerms).where(eq(accountTerms.accountId, card))).toEqual([
      { accountTermId: id, accountId: card, effectiveOn: "2020-05-09", apr: "22.490", creditLimit: "6500.50" },
    ]);

    expect(await save(card, { effectiveOn: "2020-03-17", apr: "17.25" })).toMatchObject({ success: true });
    expect(await changesOf(card)).toEqual([
      { effectiveOn: "2020-03-17", apr: "17.250", creditLimit: null },
      { effectiveOn: "2020-05-09", apr: "22.490", creditLimit: "6500.50" },
    ]);
  });

  // Each value alone, so a no-op check that skips one of them fails here.
  it("changes one value on the change's own date, and leaves the other changes alone", async () => {
    await addChange(card, "2020-01-08", "17.250", "3000.00");
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");

    expect(await edit(card, id, { apr: "22.49", creditLimit: "4000" })).toMatchObject({ success: true });
    expect((await changesOf(card))[1]).toEqual({ effectiveOn: "2020-03-17", apr: "22.490", creditLimit: "4000.00" });

    expect(await edit(card, id, { apr: "22.49", creditLimit: "" })).toMatchObject({ success: true });
    expect(await changesOf(card)).toEqual([
      { effectiveOn: "2020-01-08", apr: "17.250", creditLimit: "3000.00" },
      { effectiveOn: "2020-03-17", apr: "22.490", creditLimit: null },
    ]);
  });

  it("refuses another change's date, and one outside the window", async () => {
    const closed = await createAccount("Terms Action Test - Closed", TYPE_CREDIT_CARD, {
      openedDate: "2020-01-10",
      closedDate: "2020-12-20",
    });
    const id = await addChange(closed, "2020-03-17", "19.990", "4000.00");
    await addChange(closed, "2020-07-09", "21.490", "4000.00");
    const before = await changesOf(closed);

    expect(await edit(closed, id, { effectiveOn: "2020-07-09", apr: "19.99", creditLimit: "4000" })).toEqual({
      success: false,
      errors: {},
      message: "There's already a change on 2020-07-09. Edit that one instead.",
    });
    expect(await edit(closed, id, { effectiveOn: "2020-12-21", apr: "19.99", creditLimit: "4000" })).toEqual(
      dateRefusal("Effective from must be from 2020-01-10 through 2020-12-20.")
    );
    expect(before).toHaveLength(2);
    expect(await changesOf(closed)).toEqual(before);
  });

  it("refuses an empty loaded id rather than inserting", async () => {
    expect(await save(card, { loadedTermId: "", apr: "19.99" })).toEqual({
      success: false,
      errors: {},
      message: "Invalid rate change ID",
    });
    expect(await changesOf(card)).toEqual([]);
  });
});

describe("saveLiabilityTerms: a removed change (AC6)", () => {
  it("refuses an edit of a change that was deleted", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");
    expect(await remove(id)).toMatchObject({ success: true });

    expect(await edit(card, id, { apr: "22.49" })).toEqual(REMOVED);
    expect(await changesOf(card)).toEqual([]);
  });

  it("refuses an edit of another account's change", async () => {
    const other = await createAccount("Terms Action Test - Other card", TYPE_CREDIT_CARD);
    const id = await addChange(other, "2020-03-17", "19.990", "4000.00");

    expect(await edit(card, id, { apr: "22.49" })).toEqual(REMOVED);
    expect(await changesOf(card)).toEqual([]);
    expect(await changesOf(other)).toEqual([{ effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" }]);
  });
});

describe("two actions at once", () => {
  /**
   * Runs the real `first`, and `second` while it waits: holding audit_log stops
   * `first` in its audit trigger, with its row written but not committed.
   * Returns both results.
   */
  async function whileHeld(
    first: () => Promise<ActionState>,
    second: () => Promise<ActionState>
  ): Promise<[ActionState, ActionState]> {
    const release = gate();
    const held = gate();
    const session = db.transaction(async (tx) => {
      try {
        await tx.execute(sql`LOCK TABLE audit_log IN SHARE MODE`);
      } finally {
        held.open();
      }
      await release.wait;
    });
    session.catch(() => {});
    await held.wait;

    const earlier = first();
    let pending: Promise<ActionState> | undefined;
    try {
      await waitForBlockedSessions(1);
      pending = second();
      await waitForBlockedSessions(2);
    } finally {
      // Released even when a wait fails, or cleanup would block on the lock.
      release.open();
      await session;
      await Promise.all([earlier, pending]);
    }
    return [await earlier, await pending];
  }

  const TYPE_NAME = "Terms Action Test - Type";
  const LOAN = "Terms Action Test - Loan";
  const LOAN_TERMS = { originalPrincipal: "245000.00", maturityDate: "2050-01-10" };

  /** A liability type of the test's own, since it's about to change category. */
  async function createType(): Promise<number> {
    const [row] = await db
      .insert(accountTypes)
      .values({ accountType: TYPE_NAME, accountTypeCategoryId: CURRENT_LIABILITY_CATEGORY.id })
      .returning({ id: accountTypes.accountTypeId });
    createdTypeIds.push(row.id);
    return row.id;
  }

  const makeTypeAnAsset = (typeId: number) =>
    updateAccountType(
      emptyState,
      makeFormData({
        accountTypeId: String(typeId),
        name: TYPE_NAME,
        accountTypeCategoryId: String(CATEGORY_CURRENT_ASSET),
      })
    );

  const moveToType = (accountId: number, typeId: number) =>
    updateAccount(
      emptyState,
      makeFormData({ accountId: String(accountId), accountName: "Moved", accountTypeId: String(typeId) })
    );

  // The one test for the delete's account lock. Without it, the edit still
  // reads the row, and its UPDATE then matches nothing and reports success.
  it("refuses an edit that waits while the change is deleted (#597, AC6)", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");

    const [deletion, edited] = await whileHeld(() => remove(id), () => edit(card, id, { apr: "22.49" }));

    expect(deletion).toMatchObject({ success: true });
    expect(edited).toEqual(REMOVED);
    expect(await changesOf(card)).toEqual([]);
  });

  // The second delete finds the row before it waits, so only RETURNING tells it
  // that the first one took it.
  it("refuses a delete that waits while the change is deleted (#597, AC6)", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");

    const [deletion, second] = await whileHeld(() => remove(id), () => remove(id));

    expect(deletion).toMatchObject({ success: true });
    expect(second).toEqual(REMOVED);
  });

  // The tests for updateAccount's account lock (Issue #607, AC5). Without it, the
  // update still waits, but it has already read that the account has no changes.
  it.each([
    [
      "type to an asset's",
      { accountTypeId: String(TYPE_CHECKING) },
      { errors: {}, message: REMOVE_FIRST },
    ],
    [
      "opened date past the change",
      { openedDate: "2020-03-18" },
      {
        errors: { openedDate: ["Opened date can't be after the first rate change, on 2020-03-17."] },
        message: "Validation failed",
      },
    ],
    [
      "closed date before the change",
      { closedDate: "2020-03-16" },
      {
        errors: { closedDate: ["Closed date can't be before the last rate change, on 2020-03-17."] },
        message: "Validation failed",
      },
    ],
  ])("refuses to move the account's %s while its first change is saved", async (_name, fields, refusal) => {
    const account = { accountId: String(card), accountName: "Moved", accountTypeId: String(TYPE_CREDIT_CARD) };

    const [saved, updated] = await whileHeld(
      () => save(card, { apr: "19.99" }),
      () => updateAccount(emptyState, makeFormData({ ...account, ...fields }))
    );

    expect(saved).toMatchObject({ success: true });
    expect(updated).toEqual({ success: false, ...refusal });
    expect((await changesOf(card)).map((c) => c.effectiveOn)).toEqual(["2020-03-17"]);
    expect(await db.select().from(accounts).where(eq(accounts.accountId, card))).toEqual([
      expect.objectContaining({ accountTypeId: TYPE_CREDIT_CARD, openedDate: null, closedDate: null }),
    ]);
  });

  // The same pairs in the other order: the tests for the save reading the
  // account from the row it locks, and its dates after that lock (Issue #607,
  // AC5). Read before the lock, they're the ones the account had before.
  it.each<[string, Record<string, string>, Pick<ActionState, "errors" | "message">]>([
    ["type is changing to an asset's", { accountTypeId: String(TYPE_CHECKING) }, { errors: {}, message: NOT_A_LIABILITY }],
    [
      "opened date is moving past it",
      { openedDate: "2020-03-18", closedDate: "2020-12-20" },
      {
        errors: { effectiveOn: ["Effective from must be from 2020-03-18 through 2020-12-20."] },
        message: "Effective from must be from 2020-03-18 through 2020-12-20.",
      },
    ],
    [
      "closed date is moving before it",
      { closedDate: "2020-03-16" },
      {
        errors: { effectiveOn: ["Effective from can't be after 2020-03-16."] },
        message: "Effective from can't be after 2020-03-16.",
      },
    ],
  ])("refuses a rate change on an account whose %s", async (_name, fields, refusal) => {
    const account = { accountId: String(card), accountName: "Moved", accountTypeId: String(TYPE_CREDIT_CARD) };

    const [updated, saved] = await whileHeld(
      () => updateAccount(emptyState, makeFormData({ ...account, ...fields })),
      () => save(card, { apr: "19.99" })
    );

    expect(updated).toMatchObject({ success: true });
    expect(saved).toEqual({ success: false, ...refusal });
    expect(await changesOf(card)).toEqual([]);
  });

  // The test for updateAccount's FOR SHARE on the type (Issue #607, AC5). Without
  // it, the update reads the category the type had before, and saves.
  it("refuses to move the account to a type that's becoming an asset's", async () => {
    await addChange(card, "2020-03-17", "19.990", "4000.00");
    const typeId = await createType();

    const [moved, updated] = await whileHeld(() => makeTypeAnAsset(typeId), () => moveToType(card, typeId));

    expect(moved).toMatchObject({ success: true });
    expect(updated).toEqual({ success: false, errors: {}, message: REMOVE_FIRST });
    expect(await changesOf(card)).toHaveLength(1);
    expect(await db.select().from(accounts).where(eq(accounts.accountId, card))).toEqual([
      expect.objectContaining({ accountTypeId: TYPE_CREDIT_CARD }),
    ]);
  });

  // The test for the save reading the category from the row it locks (Issue #607,
  // AC5). Read before the FOR SHARE, it's the one the type had before, and the
  // rate change is stored on an asset.
  it("refuses a rate change on an account whose type is becoming an asset's", async () => {
    const typeId = await createType();
    const account = await createAccount("Terms Action Test - Typed", typeId);

    const [moved, saved] = await whileHeld(() => makeTypeAnAsset(typeId), () => save(account, { apr: "19.99" }));

    expect(moved).toMatchObject({ success: true });
    expect(saved).toEqual({ success: false, errors: {}, message: NOT_A_LIABILITY });
    expect(await changesOf(account)).toEqual([]);
  });

  // The tests for updateAccountType's lock (Issue #607, AC5). Without it, the
  // type's update still waits, but it has already read that no account of the
  // type has changes. Each is also the test for the first action's FOR SHARE on
  // the type: without that, the type's update reads the same and doesn't wait for it.
  it.each([
    [
      "an account of it gets its first change",
      async (typeId: number) => {
        const account = await createAccount("Terms Action Test - Typed", typeId);
        return { account, first: () => save(account, { apr: "19.99" }) };
      },
    ],
    [
      "an account with a change moves to it",
      async (typeId: number) => {
        await addChange(card, "2020-03-17", "19.990", null);
        return { account: card, first: () => moveToType(card, typeId) };
      },
    ],
  ])("refuses to make a type an asset's while %s", async (_name, setUp) => {
    const typeId = await createType();
    const { account, first } = await setUp(typeId);

    const [earlier, moved] = await whileHeld(first, () => makeTypeAnAsset(typeId));

    expect(earlier).toMatchObject({ success: true });
    expect(moved).toEqual({ success: false, errors: {}, message: TYPE_IN_USE });
    expect(await changesOf(account)).toEqual([{ effectiveOn: "2020-03-17", apr: "19.990", creditLimit: null }]);
    expect(await db.select().from(accounts).where(eq(accounts.accountId, account))).toEqual([
      expect.objectContaining({ accountTypeId: typeId }),
    ]);
    expect(await db.select().from(accountTypes).where(eq(accountTypes.accountTypeId, typeId))).toEqual([
      expect.objectContaining({ accountTypeCategoryId: CURRENT_LIABILITY_CATEGORY.id }),
    ]);
  });

  // Issue #600, AC5: loan terms never end up on an asset's account. Each save
  // adds them to an account of the type, which a test reads back by the type.
  describe.each([
    [
      "a new account",
      async (typeId: number) => () =>
        createAccountAction(emptyState, makeFormData({ accountName: LOAN, accountTypeId: String(typeId), ...LOAN_TERMS })),
    ],
    [
      "an existing account",
      async (typeId: number) => {
        const id = await createAccount(LOAN, typeId);
        const fields = { accountId: String(id), accountName: LOAN, accountTypeId: String(typeId), ...LOAN_TERMS };
        return () => updateAccount(emptyState, makeFormData(fields));
      },
    ],
  ])("loan terms saved on %s, and its type made an asset's", (_name, setUp) => {
    const loansOf = (typeId: number) =>
      db
        .select({ originalPrincipal: accounts.originalPrincipal, maturityDate: accounts.maturityDate })
        .from(accounts)
        .where(eq(accounts.accountTypeId, typeId));

    const categoryOf = async (typeId: number) =>
      (await db.select().from(accountTypes).where(eq(accountTypes.accountTypeId, typeId)))[0].accountTypeCategoryId;

    // The test for the save's FOR SHARE on the type, and for updateAccountType
    // looking for loan terms after its own lock. Without either, the type's
    // update reads that no account of it has any.
    it("refuses the type's change while the terms are saved", async () => {
      const typeId = await createType();
      const save = await setUp(typeId);

      const [saved, moved] = await whileHeld(save, () => makeTypeAnAsset(typeId));

      expect(saved).toMatchObject({ success: true });
      expect(moved).toEqual({ success: false, errors: {}, message: TYPE_IN_USE });
      expect(await loansOf(typeId)).toEqual([LOAN_TERMS]);
      expect(await categoryOf(typeId)).toBe(CURRENT_LIABILITY_CATEGORY.id);
    });

    // The test for the save reading the category from the type it locks. Read
    // before the lock, it's the one the type had before, and the terms are kept.
    it("saves without the terms while the type is changing", async () => {
      const typeId = await createType();
      const save = await setUp(typeId);

      const [moved, saved] = await whileHeld(() => makeTypeAnAsset(typeId), save);

      expect(moved).toMatchObject({ success: true });
      expect(saved).toMatchObject({ success: true });
      expect(await loansOf(typeId)).toEqual([{ originalPrincipal: null, maturityDate: null }]);
      expect(await categoryOf(typeId)).toBe(CATEGORY_CURRENT_ASSET);
    });
  });
});

describe("saveLiabilityTerms: an empty first change (AC7)", () => {
  const CLEARED = { apr: "", creditLimit: "" };

  it("refuses a change with both values empty when none precedes it", async () => {
    expect(await save(card, CLEARED)).toEqual(EMPTY_FIRST);

    // Neither a later change nor another account's counts as an earlier one.
    const other = await createAccount("Terms Action Test - Other card", TYPE_CREDIT_CARD);
    await addChange(other, "2020-01-08", "17.250", null);
    await addChange(card, "2020-07-09", "21.490", null);
    expect(await save(card, CLEARED)).toEqual(EMPTY_FIRST);
    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-07-09", apr: "21.490", creditLimit: null }]);
  });

  it("refuses clearing the first change, on its own date or a later one", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");

    expect(await edit(card, id, CLEARED)).toEqual(EMPTY_FIRST);
    // Its own row, still on the old date, isn't an earlier change.
    expect(await edit(card, id, { effectiveOn: "2020-07-09", ...CLEARED })).toEqual(EMPTY_FIRST);
    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-03-17", apr: "19.990", creditLimit: "4000.00" }]);
  });

  it("saves one after an earlier change, which then reads as not set", async () => {
    await addChange(card, "2020-03-17", "19.990", "4000.00");

    expect(await save(card, { effectiveOn: "2020-07-09", ...CLEARED })).toMatchObject({ success: true });

    const inForce = await db.execute(sql`
      SELECT to_char(t.effective_on, 'YYYY-MM-DD') AS effective_on, t.apr, t.credit_limit
      FROM ${termsInForceOn(sql`'2020-08-01'::date`)} t WHERE t.account_id = ${card}
    `);
    expect(inForce.rows).toEqual([{ effective_on: "2020-07-09", apr: null, credit_limit: null }]);
  });

  it("allows a delete that leaves an empty change first, and saving that change unchanged", async () => {
    const first = await addChange(card, "2020-03-17", "19.990", "4000.00");
    const cleared = await addChange(card, "2020-07-09", null, null);

    expect(await remove(first)).toMatchObject({ success: true });
    expect(await edit(card, cleared, { effectiveOn: "2020-07-09", ...CLEARED })).toMatchObject({ success: true });
    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-07-09", apr: null, creditLimit: null }]);
  });

  it("allows a move that leaves an empty change first", async () => {
    const first = await addChange(card, "2020-03-17", "19.990", "4000.00");
    await addChange(card, "2020-07-09", null, null);

    expect(await edit(card, first, { effectiveOn: "2020-11-23", apr: "19.99", creditLimit: "4000" })).toMatchObject({
      success: true,
    });
    expect(await changesOf(card)).toEqual([
      { effectiveOn: "2020-07-09", apr: null, creditLimit: null },
      { effectiveOn: "2020-11-23", apr: "19.990", creditLimit: "4000.00" },
    ]);
  });
});

// A refusal usually means the page was out of date, so it's refreshed too.
describe("the edit page after a refusal", () => {
  const editPage = (accountId: number) => `/accounts/${accountId}/edit`;

  it("is refreshed by a refused save, which leaves its card in place", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");
    const { nextMonth } = await databaseDays();
    const refusals: [Record<string, string>, string][] = [
      [{ apr: "22.49" }, "There's already a change on 2020-03-17. Edit that one instead."],
      [{ effectiveOn: nextMonth, apr: "22.49" }, "Effective from can't be after"],
      [{ effectiveOn: "2020-01-08", apr: "", creditLimit: "" }, EMPTY_FIRST.message],
      [{ loadedTermId: String(id + 1), apr: "22.49" }, REMOVED.message],
    ];

    for (const [fields, message] of refusals) {
      vi.mocked(revalidatePath).mockClear();
      expect(await save(card, fields)).toMatchObject({ success: false, message: expect.stringContaining(message) });
      expect(vi.mocked(revalidatePath).mock.calls).toEqual([[editPage(card)]]);
    }
  });

  // Refreshed, the page would be a 404 or have no card, and the dialog showing
  // the message would go with it.
  it("is left alone when the account was deleted or isn't a liability", async () => {
    const checking = await createAccount("Terms Action Test - Checking", TYPE_CHECKING);
    await db.delete(accounts).where(eq(accounts.accountId, card));
    vi.mocked(revalidatePath).mockClear();

    expect(await save(card, { apr: "19.99" })).toMatchObject({ success: false, message: DELETED });
    expect(await save(checking, { apr: "19.99" })).toMatchObject({ success: false, message: NOT_A_LIABILITY });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("is refreshed by a refused delete, which no longer knows its account", async () => {
    const id = await addChange(card, "2020-03-17", "19.990", "4000.00");
    expect(await remove(id)).toMatchObject({ success: true });
    vi.mocked(revalidatePath).mockClear();

    expect(await remove(id)).toEqual(REMOVED);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([["/(app)/accounts/[id]/edit", "page"]]);
  });
});
