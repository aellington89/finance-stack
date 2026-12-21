import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, accountTerms } from "@/drizzle/schema";
import { deleteLiabilityTerms, saveLiabilityTerms } from "@/lib/actions/liability-terms";
import type { ActionState } from "@/lib/actions/utils";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

// Issue #597: saveLiabilityTerms inserts (Part 2), the dates a change may take
// and deleteLiabilityTerms (Part 3). The actions run against Finances_Test with
// the session vitest-setup.ts installs. Every account here is created by the
// test, and every figure and date is made up.

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability

const DELETED = "This account was deleted. Reload the page.";

const emptyState: ActionState = { success: false, errors: {}, message: "" };

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) fd.append(key, val);
  return fd;
}

let createdAccountIds: number[];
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
  card = await createAccount("Terms Action Test - Card", TYPE_CREDIT_CARD);
});

afterEach(async () => {
  // Deleting an account deletes its changes (ON DELETE CASCADE).
  await db.delete(accounts).where(inArray(accounts.accountId, createdAccountIds));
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

  it("saves an APR alone, and a credit limit alone, leaving the other not set", async () => {
    expect(await save(card, { effectiveOn: "2020-03-17", apr: "21.49", creditLimit: "" })).toMatchObject({
      success: true,
    });
    expect(await save(card, { effectiveOn: "2020-08-04", creditLimit: "6500.50" })).toMatchObject({ success: true });

    expect(await changesOf(card)).toEqual([
      { effectiveOn: "2020-03-17", apr: "21.490", creditLimit: null },
      { effectiveOn: "2020-08-04", apr: null, creditLimit: "6500.50" },
    ]);
  });

  it("saves a change that clears both values", async () => {
    // A clearing change after an earlier one is valid; #597's Part 4 refuses
    // one with nothing before it.
    expect(await save(card, { apr: "", creditLimit: "" })).toMatchObject({ success: true });
    expect(await changesOf(card)).toEqual([{ effectiveOn: "2020-03-17", apr: null, creditLimit: null }]);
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
      message: "Only liability accounts have rates and limits.",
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
  const remove = (accountTermId: number) =>
    deleteLiabilityTerms(emptyState, makeFormData({ accountTermId: String(accountTermId) }));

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

    expect(await remove(row.id)).toEqual({
      success: false,
      errors: {},
      message: "This change was removed. Reload to see the current history.",
    });
  });
});
