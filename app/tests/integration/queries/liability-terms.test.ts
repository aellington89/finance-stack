import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, accountTerms } from "@/drizzle/schema";
import { getLiabilityTerms, termsInForceOn } from "@/lib/queries/liability-terms";

// Issue #597: the account_terms table and the one place its "in force" rule is
// written (ADR 0011). Every history here is inserted by hand, so a test can
// place a change on any date. Dated in 2020, outside the mock-data window, and
// never on a month's first day, so a rule that rounded to the month would show.
// The figures are made up.
//
// The accounts are on account type 1, which isn't a liability: the table
// doesn't check the type, the actions do (Issue #597's later parts, and #607).

const TYPE_CASH = 1; // account_types row guaranteed by vitest-setup.ts
const ACCOUNT_PREFIX = "Liability Terms Test";

const createdAccountIds: number[] = [];

beforeEach(async () => {
  // Nothing seeds account_terms, so a row here is a killed run's or a dev
  // server's, and would sit in every test's history.
  await db.delete(accountTerms);
  // A killed run skips afterEach and leaves its accounts. They never get
  // transactions, so the delete can't be refused.
  await db.delete(accounts).where(like(accounts.accountName, `${ACCOUNT_PREFIX}%`));
});

afterEach(async () => {
  if (createdAccountIds.length === 0) return;
  // Deleting an account cascades to its changes.
  await db.delete(accounts).where(inArray(accounts.accountId, createdAccountIds));
  createdAccountIds.length = 0;
});

async function createAccount(name = `${ACCOUNT_PREFIX} Acct`): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId: TYPE_CASH })
    .returning({ accountId: accounts.accountId });
  createdAccountIds.push(row.accountId);
  return row.accountId;
}

type Change = { effectiveOn: string; apr: string | null; creditLimit: string | null };

async function insertChange(accountId: number, change: Change) {
  await db.insert(accountTerms).values({ accountId, ...change });
}

const change = (effectiveOn: string, apr: string | null, creditLimit: string | null): Change => ({
  effectiveOn,
  apr,
  creditLimit,
});

type InForce = { account_id: number; effective_on: string; apr: string | null; credit_limit: string | null };

/** The rows termsInForceOn() gives for these accounts on a date, by account. */
async function inForceOn(date: string, accountIds: number[]): Promise<InForce[]> {
  const result = await db.execute<InForce>(sql`
    SELECT t.account_id, t.effective_on::text AS effective_on, t.apr::text AS apr,
           t.credit_limit::text AS credit_limit
    FROM ${termsInForceOn(sql`${date}`)} t
    WHERE t.account_id IN (${sql.join(accountIds.map((id) => sql`${id}`), sql`, `)})
    ORDER BY t.account_id
  `);
  return result.rows;
}

/** The terms in force for one account on a date, or undefined when it has no change yet. */
async function termsOn(date: string, accountId: number): Promise<InForce | undefined> {
  const rows = await inForceOn(date, [accountId]);
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0];
}

describe("termsInForceOn()", () => {
  it("gives no row for an account with no changes", async () => {
    const account = await createAccount();
    expect(await termsOn("2020-06-15", account)).toBeUndefined();
  });

  it("puts a change in force from its own date, and not the day before", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));

    expect(await termsOn("2020-03-16", account)).toBeUndefined();
    expect(await termsOn("2020-03-17", account)).toEqual({
      account_id: account,
      effective_on: "2020-03-17",
      apr: "19.990",
      credit_limit: "4000.00",
    });
    // And it carries forward with no further rows.
    expect(await termsOn("2021-11-09", account)).toMatchObject({ effective_on: "2020-03-17", apr: "19.990" });
  });

  it("takes the latest change on or before the date: between two, the earlier", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-07-09", "22.240", "4000.00"));

    expect(await termsOn("2020-05-02", account)).toMatchObject({ effective_on: "2020-03-17", apr: "19.990" });
    expect(await termsOn("2020-07-08", account)).toMatchObject({ effective_on: "2020-03-17", apr: "19.990" });
    expect(await termsOn("2020-07-09", account)).toMatchObject({ effective_on: "2020-07-09", apr: "22.240" });
  });

  it("follows a change dated between two others only until the next one", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-07-09", "22.240", "4000.00"));
    // Backdated afterward, from an old statement.
    await insertChange(account, change("2020-05-21", "20.740", "4000.00"));

    expect(await termsOn("2020-05-20", account)).toMatchObject({ apr: "19.990" });
    expect(await termsOn("2020-06-30", account)).toMatchObject({ effective_on: "2020-05-21", apr: "20.740" });
    expect(await termsOn("2020-08-03", account)).toMatchObject({ apr: "22.240" });
  });

  it("reads a change that clears both values as not set from its date", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-06-12", null, null));

    expect(await termsOn("2020-08-03", account)).toEqual({
      account_id: account,
      effective_on: "2020-06-12",
      apr: null,
      credit_limit: null,
    });
  });

  it("reads a cleared APR as not set, not the earlier one, with the limit kept", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-06-12", null, "4000.00"));

    expect(await termsOn("2020-08-03", account)).toMatchObject({ apr: null, credit_limit: "4000.00" });
  });

  it("gives one row per account, each from its own history", async () => {
    const card = await createAccount("Liability Terms Test A");
    const line = await createAccount("Liability Terms Test B");
    await insertChange(card, change("2020-02-11", "19.990", "4000.00"));
    await insertChange(card, change("2020-05-26", "21.490", "5500.00"));
    await insertChange(line, change("2020-03-04", "8.750", null));

    expect(await inForceOn("2020-04-15", [card, line])).toEqual([
      { account_id: card, effective_on: "2020-02-11", apr: "19.990", credit_limit: "4000.00" },
      { account_id: line, effective_on: "2020-03-04", apr: "8.750", credit_limit: null },
    ]);
  });

  it("takes a date expression whole, as last month's last day is written", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-04-08", "21.490", "4000.00"));

    // Without parentheses around the argument, the cast binds to the 1 alone
    // (`… - 1::date`), and Postgres can't cast an integer to a date.
    const lastDayOfMarch = sql`date_trunc('month', ${"2020-04-15"}::timestamp)::date - 1`;
    const result = await db.execute<{ effective_on: string; apr: string }>(sql`
      SELECT t.effective_on::text AS effective_on, t.apr::text AS apr
      FROM ${termsInForceOn(lastDayOfMarch)} t
      WHERE t.account_id = ${account}
    `);
    expect(result.rows).toEqual([{ effective_on: "2020-03-17", apr: "19.990" }]);
  });

  it("reads the UNIQUE's index in order, with no sort", async () => {
    // On a near-empty table the planner would pick a sequential or bitmap
    // scan, so both are turned off for this transaction only: the question is
    // whether the index's order serves the DISTINCT ON, not what's cheapest.
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
      const result = await tx.execute<{ "QUERY PLAN": string }>(
        sql`EXPLAIN SELECT * FROM ${termsInForceOn(sql`${"2020-06-15"}`)} t`,
      );
      return result.rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("account_terms_account_effective_on_key");
    expect(plan).not.toMatch(/Sort/);
  });
});

describe("getLiabilityTerms() (Issue #608)", () => {
  it("gives the terms in force today and the whole history, newest first", async () => {
    const account = await createAccount();
    // Out of order, as old statements are entered.
    await insertChange(account, change("2020-07-09", "22.240", "5500.00"));
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-05-21", "20.740", null));

    // Between two changes, so the terms in force aren't the newest row's.
    const { inForce, history } = await getLiabilityTerms(account, "2020-06-15");
    expect(inForce).toEqual({ apr: 20.74, creditLimit: null });
    expect(history).toEqual([
      { accountTermId: expect.any(Number), effectiveOn: "2020-07-09", apr: 22.24, creditLimit: 5500 },
      { accountTermId: expect.any(Number), effectiveOn: "2020-05-21", apr: 20.74, creditLimit: null },
      { accountTermId: expect.any(Number), effectiveOn: "2020-03-17", apr: 19.99, creditLimit: 4000 },
    ]);
  });

  it("puts a change dated today in force", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    expect((await getLiabilityTerms(account, "2020-03-17")).inForce).toEqual({ apr: 19.99, creditLimit: 4000 });
  });

  it("tells terms that were cleared from no terms yet", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "0", "4000.00"));
    await insertChange(account, change("2020-06-12", null, null));

    expect((await getLiabilityTerms(account, "2020-08-03")).inForce).toEqual({ apr: null, creditLimit: null });
    // Before the first change nothing is in force, but the history still shows.
    const before = await getLiabilityTerms(account, "2020-03-16");
    expect(before.inForce).toBeNull();
    expect(before.history.map((c) => [c.effectiveOn, c.apr])).toEqual([
      ["2020-06-12", null],
      ["2020-03-17", 0],
    ]);
  });

  it("leaves out other accounts' changes, even one on the same date", async () => {
    const card = await createAccount("Liability Terms Test A");
    const line = await createAccount("Liability Terms Test B");
    const none = await createAccount("Liability Terms Test C");
    await insertChange(card, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(line, change("2020-03-17", "8.750", null));
    await insertChange(line, change("2020-05-26", "9.125", null));

    // Both accounts' changes of 2020-03-17 are in force, so a join on the date
    // alone would list the card's twice.
    const terms = await getLiabilityTerms(card, "2020-05-02");
    expect(terms.inForce).toEqual({ apr: 19.99, creditLimit: 4000 });
    expect(terms.history.map((c) => c.effectiveOn)).toEqual(["2020-03-17"]);
    expect(await getLiabilityTerms(none, "2020-05-02")).toEqual({ inForce: null, history: [] });
  });
});

describe("account_terms constraints", () => {
  it("takes an APR from 0 through 100, to three decimals", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "0", null));
    await insertChange(account, change("2020-04-17", "100", null));
    await insertChange(account, change("2020-05-17", "24.125", null));

    const rows = await db
      .select({ apr: accountTerms.apr })
      .from(accountTerms)
      .where(eq(accountTerms.accountId, account))
      .orderBy(accountTerms.effectiveOn);
    expect(rows.map((r) => r.apr)).toEqual(["0.000", "100.000", "24.125"]);
  });

  it("refuses an APR below 0 or above 100", async () => {
    const account = await createAccount();
    for (const apr of ["-0.001", "100.001"]) {
      await expect(insertChange(account, change("2020-03-17", apr, null))).rejects.toMatchObject({
        cause: { code: "23514", constraint: "account_terms_apr_range" },
      });
    }
  });

  it("refuses a credit limit of zero or less", async () => {
    const account = await createAccount();
    for (const limit of ["0", "-1"]) {
      await expect(insertChange(account, change("2020-03-17", null, limit))).rejects.toMatchObject({
        cause: { code: "23514", constraint: "account_terms_credit_limit_positive" },
      });
    }
  });

  it("refuses a second change on the same account and date, even with equal values", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await expect(insertChange(account, change("2020-03-17", "19.990", "4000.00"))).rejects.toMatchObject({
      cause: { code: "23505", constraint: "account_terms_account_effective_on_key" },
    });
  });

  it("accepts a change with both values empty: the actions decide when that's allowed", async () => {
    const account = await createAccount();
    await insertChange(account, change("2020-03-17", null, null));
    expect(await termsOn("2020-03-17", account)).toMatchObject({ apr: null, credit_limit: null });
  });

  it("deletes an account's changes with the account, and no other account's", async () => {
    const account = await createAccount();
    const other = await createAccount("Liability Terms Test Other");
    await insertChange(account, change("2020-03-17", "19.990", "4000.00"));
    await insertChange(account, change("2020-07-09", "22.240", null));
    await insertChange(other, change("2020-03-17", "8.750", null));

    const countFor = async (accountId: number) =>
      (await db.select().from(accountTerms).where(eq(accountTerms.accountId, accountId))).length;
    // Present first, so the counts after the delete prove something.
    expect(await countFor(account)).toBe(2);
    expect(await countFor(other)).toBe(1);

    await db.delete(accounts).where(eq(accounts.accountId, account));

    expect(await countFor(account)).toBe(0);
    expect(await countFor(other)).toBe(1);
  });
});
