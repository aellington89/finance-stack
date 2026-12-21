import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, accountTerms } from "@/drizzle/schema";
import { saveLiabilityTerms } from "@/lib/actions/liability-terms";
import type { ActionState } from "@/lib/actions/utils";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

// Issue #597, Part 2: saveLiabilityTerms inserts. The actions run against
// Finances_Test with the session vitest-setup.ts installs. Every account here
// is created by the test, and every figure and date is made up.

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

async function createAccount(name: string, accountTypeId: number): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId })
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
