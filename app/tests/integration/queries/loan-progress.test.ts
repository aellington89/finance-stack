import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, gte } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalanceHistory, accounts, transactions } from "@/drizzle/schema";
import { EXPENSE_TYPE } from "@/lib/constants/reference-ids";
import { loanPace } from "@/lib/metrics/loan-progress";
import { getLoanHistory } from "@/lib/queries/loan-progress";
import { rebuildAccountBalance } from "@/lib/queries/rebuild-balance";
import { deleteTestAccountsNamed } from "../account-cleanup";

// Issue #600: what a loan's balances say about its payments. Dated in 2020, with
// balances from real transactions through rebuildAccountBalance(). The figures
// are made up.

const TYPE_MORTGAGE = 17; // Non-current Liability
const CATEGORY = 1; // Guaranteed by vitest-setup.ts.

const PREFIX = "Loan Progress Test";
/** 3 months before it is 2020-04-15. */
const AS_OF = "2020-07-15";

const clear = () => deleteTestAccountsNamed(PREFIX);
beforeEach(clear);
afterEach(clear);

/** A loan with its ledger, `[date, amount]`: a negative amount adds debt. */
async function createLoan(name: string, ...ledger: [date: string, amount: string][]) {
  const [{ accountId }] = await db
    .insert(accounts)
    .values({ accountName: `${PREFIX} ${name}`, accountTypeId: TYPE_MORTGAGE })
    .returning({ accountId: accounts.accountId });
  await db.insert(transactions).values(
    ledger.map(([transactionDate, amount]) => ({
      transactionDescription: "loan progress test",
      transactionDate,
      accountId,
      amount,
      transactionTypeId: EXPENSE_TYPE.id,
      transactionCategoryId: CATEGORY,
    }))
  );
  await rebuildAccountBalance(db, accountId);
  return accountId;
}

/** One loan's history. */
const historyOf = async (accountId: number, asOf = AS_OF) =>
  (await getLoanHistory([accountId], asOf)).get(accountId);

describe("getLoanHistory()", () => {
  it("gives when a loan started owing, when its debt first fell, and its balance 3 months back", async () => {
    const loan = await createLoan(
      "Older",
      ["2020-01-10", "-10000.00"],
      ["2020-02-01", "-50.00"], // Interest: the debt grows.
      ["2020-02-10", "300.00"],
      ["2020-04-14", "20.00"],
      ["2020-04-15", "300.00"],
      ["2020-04-16", "7.00"]
    );
    expect(await historyOf(loan)).toEqual({
      everOwed: true,
      owingSince: "2020-01-10",
      firstFellOn: "2020-02-10",
      // The end of April 15, so its own payment counts and the next day's doesn't.
      startBalance: -9430,
    });
  });

  it("starts from the day a loan was paid out, not its first day with a balance", async () => {
    const zeroFirst = await createLoan(
      "Zero first",
      ["2020-03-01", "0.00"],
      ["2020-05-05", "-8000.00"],
      ["2020-06-05", "250.00"]
    );
    expect(await historyOf(zeroFirst)).toEqual({
      everOwed: true,
      owingSince: "2020-05-05",
      firstFellOn: "2020-06-05",
      startBalance: 0,
    });
    // With no balance that day, there's nothing to measure from.
    const noRows = await createLoan("No rows", ["2020-05-06", "-8000.00"]);
    expect(await historyOf(noRows)).toMatchObject({ owingSince: "2020-05-06", startBalance: null });
  });

  it.each([
    ["paid off to $0.00", "500.00", "-3000.00"],
    ["overpaid by a cent", "500.01", "-2999.99"],
  ])("starts again when a loan %s is borrowed on again", async (_, payoff, startBalance) => {
    const loan = await createLoan(
      "Again",
      ["2020-01-10", "-1000.00"],
      ["2020-02-10", "500.00"],
      ["2020-03-10", payoff],
      ["2020-03-20", "-3000.00"],
      ["2020-05-20", "100.00"]
    );
    expect(await historyOf(loan)).toEqual({
      everOwed: true,
      owingSince: "2020-03-20",
      firstFellOn: "2020-05-20",
      startBalance: parseFloat(startBalance),
    });
  });

  it("doesn't start again while a cent is still owed", async () => {
    const loan = await createLoan(
      "A cent",
      ["2020-01-10", "-1000.00"],
      ["2020-02-10", "999.99"],
      ["2020-03-20", "-3000.00"]
    );
    expect(await historyOf(loan)).toMatchObject({
      owingSince: "2020-01-10",
      firstFellOn: "2020-02-10",
    });
  });

  it("has no first fall for a debt that has stayed the same or grown", async () => {
    const flat = await createLoan("Flat", ["2020-01-10", "-5000.00"]);
    const growing = await createLoan(
      "Growing",
      ["2020-01-10", "-5000.00"],
      ["2020-02-01", "-25.00"],
      // A payment smaller than that day's interest: the debt still grows.
      ["2020-03-01", "-25.00"],
      ["2020-03-01", "10.00"]
    );
    expect(await historyOf(flat)).toMatchObject({
      owingSince: "2020-01-10",
      firstFellOn: null,
      startBalance: -5000,
    });
    expect(await historyOf(growing)).toMatchObject({
      owingSince: "2020-01-10",
      firstFellOn: null,
      startBalance: -5040,
    });
  });

  it("counts a fall of a cent, and a loan that only ever owed a cent", async () => {
    const fell = await createLoan("Fell", ["2020-01-10", "-5000.00"], ["2020-03-01", "0.01"]);
    const owed = await createLoan("Owed", ["2020-01-10", "-0.01"], ["2020-02-10", "0.01"]);
    expect(await historyOf(fell)).toMatchObject({ firstFellOn: "2020-03-01" });
    expect(await historyOf(owed)).toMatchObject({ everOwed: true, owingSince: null });
  });

  it("tells a loan that's paid off from one that never owed anything", async () => {
    const paidOff = await createLoan(
      "Paid off",
      ["2020-01-10", "-900.00"],
      ["2020-02-10", "400.00"],
      ["2020-06-10", "500.00"]
    );
    const neverOwed = await createLoan("Never owed", ["2020-01-10", "0.00"], ["2020-02-10", "15.00"]);

    const notOwing = { owingSince: null, firstFellOn: null };
    expect(await historyOf(paidOff)).toEqual({ everOwed: true, ...notOwing, startBalance: -500 });
    expect(await historyOf(neverOwed)).toEqual({ everOwed: false, ...notOwing, startBalance: 15 });
  });

  it("reads nothing after the as-of date", async () => {
    const loan = await createLoan(
      "Later",
      ["2020-01-10", "0.00"],
      ["2020-03-10", "-2000.00"],
      ["2020-07-16", "100.00"],
      ["2020-08-10", "1900.00"],
      ["2020-09-10", "-700.00"]
    );
    expect(await historyOf(loan)).toEqual({
      everOwed: true,
      owingSince: "2020-03-10",
      firstFellOn: null,
      startBalance: -2000,
    });
    // Before it was paid out, it had never owed anything.
    expect(await historyOf(loan, "2020-03-09")).toMatchObject({ everOwed: false, owingSince: null });
    expect(await historyOf(loan, "2020-07-16")).toMatchObject({ firstFellOn: "2020-07-16" });
  });

  it("counts 3 months back from a month's end to the day loanPace() does", async () => {
    const loan = await createLoan(
      "Month end",
      ["2020-01-10", "-10000.00"],
      ["2020-02-28", "1000.00"],
      ["2020-02-29", "2000.00"],
      ["2020-03-01", "202.23"],
      ["2020-05-31", "100.00"]
    );
    const asOf = "2020-05-31";
    const history = await historyOf(loan, asOf);
    // February 29's: the last day of a shorter month.
    expect(history).toMatchObject({ startBalance: -7000 });
    // $302.23 over the 92 days since is $100.00 a month.
    expect(loanPace({ asOf, balance: -6697.77, statedApr: 6, ...history! })).toBe(100);
  });

  it("carries the last stored balance forward", async () => {
    const loan = await createLoan("Carried", ["2020-01-10", "-4000.00"], ["2020-02-10", "50.00"]);
    const removed = await db
      .delete(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, loan),
          gte(accountBalanceHistory.balanceDate, "2020-03-01")
        )
      )
      .returning({ day: accountBalanceHistory.balanceDate });
    expect(removed.map((r) => r.day)).toContain("2020-04-15");

    expect(await historyOf(loan)).toEqual({
      everOwed: true,
      owingSince: "2020-01-10",
      firstFellOn: "2020-02-10",
      startBalance: -3950,
    });
  });

  it("keeps several loans apart, and lists only the ones asked for", async () => {
    // Its debt never falls, though it's less than the other's from April 1.
    const first = await createLoan("First", ["2020-01-10", "-6000.00"], ["2020-03-05", "-200.00"]);
    const second = await createLoan(
      "Second",
      ["2020-01-20", "-300.00"],
      ["2020-02-20", "300.00"],
      ["2020-04-01", "-9000.00"],
      ["2020-05-01", "100.00"]
    );
    // It owes less than "Second", so next to that loan's last day, its first would look like a fall.
    const third = await createLoan("Third", ["2020-01-10", "-70.00"]);
    await createLoan("Not asked for", ["2020-01-10", "-80.00"]);

    expect(await getLoanHistory([second, third, first], AS_OF)).toEqual(
      new Map([
        [
          first,
          { everOwed: true, owingSince: "2020-01-10", firstFellOn: null, startBalance: -6200 },
        ],
        [
          second,
          {
            everOwed: true,
            owingSince: "2020-04-01",
            firstFellOn: "2020-05-01",
            startBalance: -9000,
          },
        ],
        [
          third,
          { everOwed: true, owingSince: "2020-01-10", firstFellOn: null, startBalance: -70 },
        ],
      ])
    );
  });

  it("runs no query with no loans", async () => {
    const execute = vi.spyOn(db, "execute");
    try {
      expect(await getLoanHistory([], AS_OF)).toEqual(new Map());
      expect(execute).not.toHaveBeenCalled();
    } finally {
      execute.mockRestore();
    }
  });
});
