import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, gt, inArray, like, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accountBalanceHistory,
  accounts,
  accountTerms,
  balanceTransfers,
  transactions,
} from "@/drizzle/schema";
import { EXPENSE_TYPE } from "@/lib/constants/reference-ids";
import { getActiveTransferBalances } from "@/lib/queries/balance-transfers";
import { getCreditUtilization, getDebtCost, getDebtPositions } from "@/lib/queries/debt-cost";
import { getDebtServiceSummary } from "@/lib/queries/liabilities-drilldown";
import {
  LIABILITY_CURRENT_CATEGORY_ID,
  LIABILITY_NON_CURRENT_CATEGORY_ID,
} from "@/lib/queries/liability-categories";
import { rebuildAccountBalance } from "@/lib/queries/rebuild-balance";
import { deleteTestAccountsNamed } from "../account-cleanup";

// Issue #598: what the debt cost and utilization figures read, and both
// figures. Dated in 2020 or 2015, before the mock data's liabilities have
// balances, except the cases with no end date. Balances come from real
// transactions through rebuildAccountBalance(). The figures are made up.

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability
const TYPE_MORTGAGE = 17; // Non-current Liability
// transaction_categories rows guaranteed by vitest-setup.ts, the last two with their roles.
const CATEGORY = 1;
const INTEREST_PAID = 13;
const INTEREST_ACCRUED = 14;

const PREFIX = "Debt Cost Test";
const AS_OF = "2020-06-30";
/**
 * getDebtCost() adds up every liability in the database, so its cases are dated
 * before any other suite's rows: what a killed run left has no balance then.
 */
const COST_AS_OF = "2015-06-30";
/** 73 days with both ends: a fifth of a year, so an effective APR is 5 × interest ÷ average. */
const COST_FROM = "2015-04-19";

/** For a test that reads today: a run that crosses midnight UTC can see two days. */
const CROSSES_MIDNIGHT = { retry: 1 };

/** This suite's rows, a killed run's included, and every account's terms. */
async function clear() {
  // Nothing seeds account_terms, so a row here is a killed run's or a dev server's.
  await db.delete(accountTerms);
  const own = db
    .select({ id: accounts.accountId })
    .from(accounts)
    .where(like(accounts.accountName, `${PREFIX}%`));
  const ownPostings = db
    .select({ id: transactions.transactionId })
    .from(transactions)
    .where(inArray(transactions.accountId, own));
  await db
    .delete(balanceTransfers)
    .where(inArray(balanceTransfers.transferTransactionId, ownPostings));
  await deleteTestAccountsNamed(PREFIX);
}

beforeEach(clear);
afterEach(clear);

/** An account with its ledger, `[date, amount, category]`, and its terms, `[from, APR, limit]`. */
async function createAccount(
  name: string,
  fields: {
    typeId?: number;
    openedDate?: string;
    closedDate?: string;
    originalPrincipal?: string;
    maturityDate?: string;
    ledger: [date: string, amount: string, categoryId?: number][];
    terms?: [effectiveOn: string, apr: string | null, creditLimit: string | null][];
  }
): Promise<number> {
  const [{ accountId }] = await db
    .insert(accounts)
    .values({
      accountName: `${PREFIX} ${name}`,
      accountTypeId: fields.typeId ?? TYPE_CREDIT_CARD,
      openedDate: fields.openedDate,
      closedDate: fields.closedDate,
      originalPrincipal: fields.originalPrincipal,
      maturityDate: fields.maturityDate,
    })
    .returning({ accountId: accounts.accountId });
  await db.insert(transactions).values(
    fields.ledger.map(([transactionDate, amount, categoryId]) => ({
      transactionDescription: "debt cost test",
      transactionDate,
      accountId,
      amount,
      transactionTypeId: EXPENSE_TYPE.id,
      transactionCategoryId: categoryId ?? CATEGORY,
    }))
  );
  for (const [effectiveOn, apr, creditLimit] of fields.terms ?? []) {
    await db.insert(accountTerms).values({ accountId, effectiveOn, apr, creditLimit });
  }
  await rebuildAccountBalance(db, accountId);
  return accountId;
}

/** A balance transfer onto the account: its posting, and its promo's end date and APR. */
async function addTransfer(
  accountId: number,
  [transactionDate, amount]: [date: string, amount: string],
  promo: { ends: string; apr: string }
): Promise<void> {
  const [{ id }] = await db
    .insert(transactions)
    .values({
      transactionDescription: "debt cost test transfer",
      transactionDate,
      accountId,
      amount,
      transactionTypeId: EXPENSE_TYPE.id,
      transactionCategoryId: CATEGORY,
    })
    .returning({ id: transactions.transactionId });
  await db
    .insert(balanceTransfers)
    .values({ transferTransactionId: id, promoEndDate: promo.ends, promoApr: promo.apr });
  await rebuildAccountBalance(db, accountId);
}

async function databaseDays() {
  const { rows } = await db.execute<{
    today: string;
    yesterday: string;
    tomorrow: string;
    start: string;
  }>(
    // `start` makes a range of 73 days, as COST_FROM does.
    sql`SELECT CURRENT_DATE::text AS today, (CURRENT_DATE - 1)::text AS yesterday,
               (CURRENT_DATE + 1)::text AS tomorrow, (CURRENT_DATE - 72)::text AS start`
  );
  return rows[0];
}

/** The positions of this suite's accounts, in the order they came. */
const positions = async (dateTo?: string) =>
  (await getDebtPositions(dateTo)).filter((p) => p.accountName.startsWith(PREFIX));

describe("getDebtPositions()", () => {
  it("gives each open liability's balance and terms, and leaves out assets", async () => {
    const card = await createAccount("Card", {
      ledger: [["2020-02-10", "-1250.40"]],
      terms: [["2020-02-10", "21.990", "5000.00"]],
    });
    const mortgage = await createAccount("Mortgage", {
      typeId: TYPE_MORTGAGE,
      originalPrincipal: "210000.50",
      maturityDate: "2049-12-31",
      ledger: [["2020-01-15", "-200000.00"], ["2020-06-30", "900.00"]],
      terms: [["2020-01-15", "6.125", null]],
    });
    const noTerms = await createAccount("No terms", { ledger: [["2020-03-05", "-80.00"]] });
    await createAccount("Checking", { typeId: TYPE_CHECKING, ledger: [["2020-01-02", "3000.00"]] });

    expect(await positions(AS_OF)).toEqual([
      {
        accountId: card,
        accountName: `${PREFIX} Card`,
        categoryId: LIABILITY_CURRENT_CATEGORY_ID,
        balance: -1250.4,
        statedApr: 21.99,
        creditLimit: 5000,
        originalPrincipal: null,
        maturityDate: null,
        asOf: AS_OF,
      },
      {
        accountId: mortgage,
        accountName: `${PREFIX} Mortgage`,
        categoryId: LIABILITY_NON_CURRENT_CATEGORY_ID,
        balance: -199100,
        statedApr: 6.125,
        creditLimit: null,
        originalPrincipal: 210000.5,
        maturityDate: "2049-12-31",
        asOf: AS_OF,
      },
      expect.objectContaining({
        accountId: noTerms,
        balance: -80,
        statedApr: null,
        creditLimit: null,
      }),
    ]);
  });

  it("gives either loan term alone, with no rates or limits", async () => {
    const ledger: [string, string][] = [["2020-01-15", "-4000.00"]];
    await createAccount("Principal", { originalPrincipal: "5000.00", ledger });
    await createAccount("Maturity", { maturityDate: "2025-01-15", ledger });
    expect(await positions(AS_OF)).toMatchObject([
      { statedApr: null, originalPrincipal: 5000, maturityDate: null },
      { statedApr: null, originalPrincipal: null, maturityDate: "2025-01-15" },
    ]);
  });

  it("keeps a card in credit, with its balance's sign", async () => {
    await createAccount("In credit", {
      ledger: [["2020-02-10", "-100.00"], ["2020-03-01", "125.50"]],
      terms: [["2020-02-10", "0", "1000.00"]],
    });
    expect(await positions(AS_OF)).toMatchObject([
      { balance: 25.5, statedApr: 0, creditLimit: 1000 },
    ]);
  });

  it("reads the balance and terms of the end date, not later ones", async () => {
    await createAccount("Card", {
      ledger: [["2020-01-10", "-500.00"], ["2020-07-01", "-9000.00"]],
      terms: [
        ["2020-01-10", "19.990", "4000.00"],
        ["2020-05-21", "20.740", "4500.00"],
        ["2020-06-15", null, "4500.00"],
        ["2020-07-01", "24.990", "9000.00"],
      ],
    });
    expect(await positions("2020-05-20")).toMatchObject([{ statedApr: 19.99, creditLimit: 4000 }]);
    expect(await positions("2020-05-21")).toMatchObject([{ statedApr: 20.74, creditLimit: 4500 }]);
    // The APR was cleared on Jun 15, so it isn't set: 20.74 doesn't carry on.
    expect(await positions(AS_OF)).toMatchObject([
      { balance: -500, statedApr: null, creditLimit: 4500 },
    ]);
  });

  it("counts an account until the day it closes, and from its first balance", async () => {
    await createAccount("Closed", { closedDate: "2020-07-01", ledger: [["2020-01-10", "-60.00"]] });
    await createAccount("Later", { ledger: [["2020-07-01", "-70.00"]] });

    expect(await positions(AS_OF)).toMatchObject([{ accountName: `${PREFIX} Closed` }]);
    expect(await positions("2020-07-01")).toMatchObject([{ accountName: `${PREFIX} Later` }]);
  });

  it("leaves out an account from its closed date, even with balances after it", async () => {
    const card = await createAccount("Closed later", { ledger: [["2020-01-10", "-60.00"]] });
    expect(await positions(AS_OF)).toMatchObject([{ accountId: card }]);

    // As the account form saves it: the balances aren't rebuilt.
    await db.update(accounts).set({ closedDate: AS_OF }).where(eq(accounts.accountId, card));
    expect(await positions("2020-06-29")).toMatchObject([{ accountId: card }]);
    expect(await positions(AS_OF)).toEqual([]);
  });

  it("reads today's balance and terms, with no end date or one from today on", CROSSES_MIDNIGHT, async () => {
    const { today, yesterday, tomorrow } = await databaseDays();
    const card = await createAccount("Card", {
      ledger: [["2020-01-10", "-500.00"], [today, "-20.00"]],
      terms: [
        [yesterday, "19.990", "4000.00"],
        [today, "22.490", "4500.00"],
        [tomorrow, "24.990", "9000.00"],
      ],
    });
    // Its last balance is yesterday's.
    const closed = await createAccount("Closed today", {
      closedDate: today,
      ledger: [["2020-01-10", "-60.00"]],
    });
    const lastBalance = await db.execute(sql`
      SELECT MAX(balance_date)::text AS day FROM account_balance_history WHERE account_id = ${closed}
    `);
    expect(lastBalance.rows).toEqual([{ day: yesterday }]);
    // Open, but with no row stored for today yet: its latest is yesterday's too.
    const noRowToday = await createAccount("No row today", { ledger: [["2020-01-10", "-75.00"]] });
    const removed = await db
      .delete(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, noRowToday),
          eq(accountBalanceHistory.balanceDate, today)
        )
      )
      .returning({ day: accountBalanceHistory.balanceDate });
    expect(removed).toEqual([{ day: today }]);

    const current = await positions();
    expect(current).toEqual([
      expect.objectContaining({
        accountId: card,
        balance: -520,
        statedApr: 22.49,
        creditLimit: 4500,
        asOf: today,
      }),
      // As of today, not the day of the stored balance.
      expect.objectContaining({ accountId: noRowToday, balance: -75, asOf: today }),
    ]);

    expect(await positions(today)).toEqual(current);
    // There are no balances after today, so a later end date reads today's.
    expect(await positions(tomorrow)).toEqual(current);
  });
});

describe("getDebtCost()", () => {
  it("weights each APR by what is owed at it, and says how much debt that covers", async () => {
    const card = await createAccount("Card", {
      ledger: [["2015-02-10", "-1000.00"]],
      terms: [["2015-02-10", "20", null]],
    });
    const mortgage = await createAccount("Mortgage", {
      typeId: TYPE_MORTGAGE,
      ledger: [["2015-01-15", "-3000.00"]],
      terms: [["2015-01-15", "8", null]],
    });
    const noTerms = await createAccount("No terms", { ledger: [["2015-03-05", "-500.00"]] });

    // (1,000 x 20% + 3,000 x 8%) / 4,000. The plain average is 14%.
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toEqual({
      weightedApr: 11,
      coveredDebt: 4000,
      totalDebt: 4500,
      monthlyInterest: 36.67,
      bands: [
        { key: "5_to_10", owed: 3000, percent: 66.67 },
        { key: "20_and_over", owed: 1000, percent: 22.22 },
        { key: "not_set", owed: 500, percent: 11.11 },
      ],
      accounts: [
        { accountId: card, statedApr: 20, effectiveApr: null },
        { accountId: mortgage, statedApr: 8, effectiveApr: null },
        { accountId: noTerms, statedApr: null, effectiveApr: null },
      ],
    });
  });

  it("counts no debt or weight for a card in credit", async () => {
    await createAccount("In credit", {
      ledger: [["2015-02-10", "200.00"]],
      terms: [["2015-02-10", "24.990", null]],
    });
    // The only account with an APR owes nothing: no rate, but not `null` either.
    await createAccount("No terms", { ledger: [["2015-02-10", "-300.00"]] });
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toMatchObject({
      weightedApr: null,
      monthlyInterest: null,
      coveredDebt: 0,
      totalDebt: 300,
      bands: [{ key: "not_set", owed: 300, percent: 100 }],
    });

    await createAccount("Card", {
      ledger: [["2015-02-10", "-1000.00"]],
      terms: [["2015-02-10", "12", null]],
    });
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toMatchObject({
      weightedApr: 12,
      monthlyInterest: 10,
      coveredDebt: 1000,
      totalDebt: 1300,
    });
  });

  it("counts a transfer at its promo APR until the promo ends", async () => {
    const card = await createAccount("Card", {
      ledger: [["2015-02-10", "-400.00"]],
      terms: [["2015-02-10", "21.990", null]],
    });
    await addTransfer(card, ["2015-03-01", "-1000.00"], { ends: "2015-07-01", apr: "3.99" });
    const noApr = await createAccount("No APR", { ledger: [["2015-02-10", "-250.00"]] });
    await addTransfer(noApr, ["2015-03-01", "-600.00"], { ends: "2015-07-01", apr: "6.5" });

    // The day before the promos end, then the day they do.
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toMatchObject({
      coveredDebt: 2000,
      totalDebt: 2250,
      bands: [
        { key: "under_5", owed: 1000 },
        { key: "5_to_10", owed: 600 },
        { key: "20_and_over", owed: 400 },
        { key: "not_set", owed: 250 },
      ],
    });
    expect(await getDebtCost(COST_FROM, "2015-07-01")).toMatchObject({
      weightedApr: 21.99,
      coveredDebt: 1400,
      totalDebt: 2250,
      bands: [
        { key: "20_and_over", owed: 1400 },
        { key: "not_set", owed: 850 },
      ],
    });
  });

  it("counts what is left on each of a card's transfers at its own APR", async () => {
    // The $300 payment clears the $100 purchase, then $200 of the first transfer.
    const card = await createAccount("Card", {
      ledger: [["2015-01-10", "-100.00"], ["2015-05-01", "300.00"]],
      terms: [["2015-01-10", "20", null]],
    });
    await addTransfer(card, ["2015-02-01", "-800.00"], { ends: "2015-12-01", apr: "2.99" });
    await addTransfer(card, ["2015-03-01", "-500.00"], { ends: "2016-06-01", apr: "7.99" });

    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toMatchObject({
      totalDebt: 1100,
      bands: [
        { key: "under_5", owed: 600 },
        { key: "5_to_10", owed: 500 },
      ],
    });
    expect(await getDebtCost(COST_FROM, "2015-12-01")).toMatchObject({
      totalDebt: 1100,
      bands: [
        { key: "5_to_10", owed: 500 },
        { key: "20_and_over", owed: 600 },
      ],
    });
  });

  it("gives nothing without a stated APR in force, even with an active transfer", async () => {
    const card = await createAccount("Card", { ledger: [["2015-02-10", "-400.00"]] });
    await addTransfer(card, ["2015-03-01", "-1000.00"], { ends: "2015-12-01", apr: "0" });
    const { transfers } = await getActiveTransferBalances(COST_AS_OF);
    expect(transfers).toMatchObject([{ accountId: card, owed: 1000 }]);
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toBeNull();

    await db.insert(accountTerms).values([
      { accountId: card, effectiveOn: "2015-04-01", creditLimit: "5000.00" },
      { accountId: card, effectiveOn: "2015-05-01", apr: "19.990", creditLimit: "5000.00" },
      { accountId: card, effectiveOn: "2015-06-01", creditLimit: "5000.00" },
    ]);
    // A limit alone, then an APR, then the APR cleared.
    expect(await getDebtCost(COST_FROM, "2015-04-30")).toBeNull();
    expect(await getDebtCost(COST_FROM, "2015-05-31")).not.toBeNull();
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toBeNull();
  });

  it("uses the APR and balance of the end date, not later ones", async () => {
    await createAccount("Card", {
      ledger: [["2015-01-10", "-500.00"], ["2015-07-01", "-9000.00"]],
      terms: [
        ["2015-01-10", "19.990", null],
        ["2015-07-01", "24.990", null],
      ],
    });
    expect(await getDebtCost(COST_FROM, COST_AS_OF)).toMatchObject({
      weightedApr: 19.99,
      totalDebt: 500,
    });
    expect(await getDebtCost(COST_FROM, "2015-07-01")).toMatchObject({
      weightedApr: 24.99,
      totalDebt: 9500,
    });
  });

  it("uses today's APRs and promos with no end date", CROSSES_MIDNIGHT, async () => {
    const { today, yesterday, tomorrow, start } = await databaseDays();
    // An APR on no debt, so there is a result to compare with: the test data's
    // own debts and its active transfer are in both.
    await createAccount("In credit", {
      ledger: [["2015-01-10", "10.00"]],
      terms: [[yesterday, "15", null]],
    });
    const before = await getDebtCost(start, undefined);

    const card = await createAccount("Card", {
      ledger: [["2015-01-10", "-600.00"]],
      terms: [
        [yesterday, "19.990", null],
        [today, "22.490", null],
      ],
    });
    await addTransfer(card, ["2015-03-01", "-1000.00"], { ends: tomorrow, apr: "3.99" });
    await addTransfer(card, ["2015-03-01", "-300.00"], { ends: today, apr: "7.99" });
    const closed = await createAccount("Closed today", {
      closedDate: today,
      ledger: [["2015-01-10", "-60.00"]],
      terms: [["2015-01-10", "12", null]],
    });
    const after = await getDebtCost(start, undefined);
    if (!before || !after) throw new Error("expected a result with an APR in force");

    const owedIn = (cost: typeof after, key: string) =>
      cost.bands.find((b) => b.key === key)?.owed ?? 0;
    const added = (key: string) => owedIn(after, key) - owedIn(before, key);
    expect(after.totalDebt - before.totalDebt).toBeCloseTo(1900, 2);
    expect(added("under_5")).toBeCloseTo(1000, 2);
    expect(added("5_to_10")).toBeCloseTo(0, 2);
    expect(added("10_to_20")).toBeCloseTo(0, 2);
    // The $600, and the $300 whose promo ended today.
    expect(added("20_and_over")).toBeCloseTo(900, 2);
    expect(after.accounts).toContainEqual({
      accountId: card,
      statedApr: 22.49,
      effectiveApr: null,
    });
    expect(after.accounts.map((a) => a.accountId)).not.toContain(closed);
  });
});

/** Each account's two APRs over COST_FROM to COST_AS_OF, in account id order. */
const aprs = async () => (await getDebtCost(COST_FROM, COST_AS_OF))?.accounts;

describe("getDebtCost()'s effective APR", () => {
  it("is the interest charged, as a yearly rate on the average owed", async () => {
    // $1,000 for 33 days, then $635 for 40: $800 on average. The first day has two
    // charges, and still counts once in it.
    const card = await createAccount("Card", {
      ledger: [
        ["2015-01-10", "-960.00"],
        [COST_FROM, "-25.00", INTEREST_ACCRUED],
        [COST_FROM, "-15.00", INTEREST_ACCRUED],
        ["2015-05-22", "365.00", INTEREST_PAID],
      ],
      terms: [["2015-01-10", "21.990", null]],
    });
    expect(await aprs()).toEqual([
      { accountId: card, statedApr: 21.99, effectiveApr: expect.closeTo(25, 8) },
    ]);

    // Debt Service, on the same tab, counts the same interest.
    const debtService = await getDebtServiceSummary(COST_FROM, COST_AS_OF);
    expect(debtService.interestAccrued).toBe(-40);
  });

  it("counts days in credit as nothing owed, not as negative debt", async () => {
    // $365 for 40 days, then $270 in credit for 33: $200 on average.
    const card = await createAccount("Card", {
      ledger: [
        ["2015-01-10", "-355.00"],
        [COST_FROM, "-10.00", INTEREST_ACCRUED],
        ["2015-05-29", "635.00"],
      ],
      terms: [["2015-01-10", "21.990", null]],
    });
    expect(await aprs()).toEqual([
      { accountId: card, statedApr: 21.99, effectiveApr: expect.closeTo(25, 8) },
    ]);
  });

  it("judges an account opened partway through on its own days, 28 at least", async () => {
    const open = (name: string, day: string) =>
      createAccount(name, {
        ledger: [[day, "-972.00"], [day, "-28.00", INTEREST_ACCRUED]],
        terms: [[day, "21.990", null]],
      });
    const days28 = await open("28 days", "2015-06-03");
    const days27 = await open("27 days", "2015-06-04");
    expect(await aprs()).toEqual([
      // 2.8% in 28 days, so 0.1% a day.
      { accountId: days28, statedApr: 21.99, effectiveApr: expect.closeTo(36.5, 8) },
      { accountId: days27, statedApr: 21.99, effectiveApr: null },
    ]);
  });

  it("leaves out interest from before the account's opened date, which has no balances", async () => {
    // $973 from June 3rd, its opened date, then $1,001 from the 17th: $987 on average over 28 days.
    const card = await createAccount("Card", {
      openedDate: "2015-06-03",
      ledger: [
        ["2015-05-17", "-28.00", INTEREST_ACCRUED],
        ["2015-06-03", "-973.00"],
        ["2015-06-17", "-28.00", INTEREST_ACCRUED],
      ],
      terms: [["2015-06-03", "21.990", null]],
    });
    expect(await aprs()).toEqual([
      { accountId: card, statedApr: 21.99, effectiveApr: expect.closeTo((36.5 * 1000) / 987, 8) },
    ]);
  });

  it("needs 28 days with something owed, together or apart", async () => {
    // $1,000 for 20 days, $200 in credit for 11, then $1,000 again until it's paid off.
    const paidOffOn = (name: string, day: string) =>
      createAccount(name, {
        ledger: [
          ["2015-01-10", "-972.00"],
          [COST_FROM, "-28.00", INTEREST_ACCRUED],
          ["2015-05-09", "1200.00"],
          ["2015-05-20", "-1200.00"],
          [day, "1000.00"],
        ],
        terms: [["2015-01-10", "21.990", null]],
      });
    const owed28 = await paidOffOn("Owed 28 days", "2015-05-28");
    const owed27 = await paidOffOn("Owed 27 days", "2015-05-27");
    // Leftover interest after a payoff, paid the next day: 36,500% by the formula alone.
    const leftover = await createAccount("Leftover interest", {
      ledger: [
        ["2015-01-10", "-1000.00"],
        [COST_FROM, "1000.00"],
        ["2015-05-10", "-15.00", INTEREST_ACCRUED],
        ["2015-05-11", "15.00"],
      ],
      terms: [["2015-01-10", "21.990", null]],
    });
    expect(await aprs()).toEqual([
      // $28 on $1,000 for 28 of the 73 days.
      { accountId: owed28, statedApr: 21.99, effectiveApr: expect.closeTo(36.5, 8) },
      { accountId: owed27, statedApr: 21.99, effectiveApr: null },
      { accountId: leftover, statedApr: 21.99, effectiveApr: null },
    ]);
  });

  it("counts interest on the range's first and last days, not just outside it", async () => {
    // $999 for 72 days, then $1,072: $1,000 on average, for $27 + $73.
    const card = await createAccount("Card", {
      ledger: [
        ["2015-01-10", "-922.00"],
        ["2015-04-18", "-50.00", INTEREST_ACCRUED],
        [COST_FROM, "-27.00", INTEREST_ACCRUED],
        [COST_AS_OF, "-73.00", INTEREST_ACCRUED],
        ["2015-07-01", "-60.00", INTEREST_ACCRUED],
      ],
      terms: [["2015-01-10", "21.990", null]],
    });
    expect(await aprs()).toEqual([
      { accountId: card, statedApr: 21.99, effectiveApr: expect.closeTo(50, 8) },
    ]);
  });

  it("gives each account its own, with or without a stated APR", async () => {
    const statedOnly = await createAccount("Stated only", {
      ledger: [["2015-01-10", "-500.00"]],
      terms: [["2015-01-10", "21.990", null]],
    });
    const effectiveOnly = await createAccount("Effective only", {
      ledger: [["2015-01-10", "-980.00"], [COST_FROM, "-20.00", INTEREST_ACCRUED]],
    });
    expect(await aprs()).toEqual([
      { accountId: statedOnly, statedApr: 21.99, effectiveApr: null },
      { accountId: effectiveOnly, statedApr: null, effectiveApr: expect.closeTo(10, 8) },
    ]);
  });

  it("counts through today with no end date", CROSSES_MIDNIGHT, async () => {
    const { today, tomorrow, start } = await databaseDays();
    // $999 for 72 days, then $1,072 today: $1,000 on average.
    const card = await createAccount("Card", {
      ledger: [
        ["2015-01-10", "-999.00"],
        [today, "-73.00", INTEREST_ACCRUED],
        [tomorrow, "-50.00", INTEREST_ACCRUED],
      ],
      terms: [["2015-01-10", "21.990", null]],
    });
    const cost = await getDebtCost(start, undefined);
    expect(cost?.accounts).toContainEqual({
      accountId: card,
      statedApr: 21.99,
      effectiveApr: expect.closeTo(36.5, 8),
    });
  });

  it("doesn't change when the account gets a closed date ahead of time", CROSSES_MIDNIGHT, async () => {
    const { today, start } = await databaseDays();
    // $1,000 for the whole range, but for its last days: $2,000 from 10 days ago.
    const { rows: [days] } = await db.execute<{ tenAgo: string; inThirty: string }>(
      sql`SELECT (CURRENT_DATE - 10)::text AS "tenAgo", (CURRENT_DATE + 30)::text AS "inThirty"`
    );
    const card = await createAccount("Closing", {
      ledger: [
        ["2015-01-10", "-980.00"],
        [start, "-20.00", INTEREST_ACCRUED],
        [days.tenAgo, "-1000.00"],
      ],
      terms: [["2015-01-10", "21.990", null]],
    });
    const aprOf = async (dateTo?: string) =>
      (await getDebtCost(start, dateTo))?.accounts.find((a) => a.accountId === card)?.effectiveApr;
    // 62 days at $1,000 and 11 at $2,000: 5 x $20 on $1,150.68.
    const expected = expect.closeTo((100 * 5 * 20) / ((62 * 1000 + 11 * 2000) / 73), 8);
    expect(await aprOf()).toEqual(expected);

    // Its balances stop where they are, as they did once the date was saved (Issue #641).
    await db.update(accounts).set({ closedDate: days.inThirty }).where(eq(accounts.accountId, card));
    await db
      .delete(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, card),
          gt(accountBalanceHistory.balanceDate, days.tenAgo)
        )
      );
    expect(await aprOf()).toEqual(expected);
    expect(await aprOf(today)).toEqual(expected);
  });
});

// Only this suite's accounts have terms (clear()), so no other row can be in these.
describe("getCreditUtilization()", () => {
  it("counts current accounts with a limit, and lists long-term ones too", async () => {
    const card = await createAccount("Card", {
      ledger: [["2020-02-10", "-1250.40"]],
      terms: [["2020-02-10", "21.990", "5000.00"]],
    });
    const inCredit = await createAccount("In credit", {
      ledger: [["2020-02-10", "75.00"]],
      terms: [["2020-02-10", null, "1000.00"]],
    });
    const heloc = await createAccount("HELOC", {
      typeId: TYPE_MORTGAGE,
      ledger: [["2020-01-15", "-60000.00"]],
      terms: [["2020-01-15", "8", "80000.00"]],
    });
    await createAccount("No limit", {
      ledger: [["2020-02-10", "-900.00"]],
      terms: [["2020-02-10", "19.990", null]],
    });

    const named = (name: string) => `${PREFIX} ${name}`;
    expect(await getCreditUtilization(AS_OF)).toEqual({
      overall: { owed: 1250.4, limit: 6000, available: 4749.6 },
      lines: [
        { accountId: heloc, accountName: named("HELOC"), longTerm: true, owed: 60000, limit: 80000 },
        { accountId: card, accountName: named("Card"), longTerm: false, owed: 1250.4, limit: 5000 },
        { accountId: inCredit, accountName: named("In credit"), longTerm: false, owed: 0, limit: 1000 },
      ],
    });
  });

  it("gives nothing without a limit in force, even with an active transfer", async () => {
    const card = await createAccount("Card", { ledger: [["2020-02-10", "-400.00"]] });
    await addTransfer(card, ["2020-03-01", "-1000.00"], { ends: "2020-12-01", apr: "0" });
    const { transfers } = await getActiveTransferBalances(AS_OF);
    expect(transfers).toContainEqual(expect.objectContaining({ accountId: card, owed: 1000 }));
    expect(await getCreditUtilization(AS_OF)).toBeNull();

    await db.insert(accountTerms).values([
      { accountId: card, effectiveOn: "2020-04-01", apr: "19.990" },
      { accountId: card, effectiveOn: "2020-05-01", apr: "19.990", creditLimit: "5000.00" },
      { accountId: card, effectiveOn: "2020-06-01", apr: "19.990" },
    ]);
    // An APR alone, then a limit, then the limit cleared.
    expect(await getCreditUtilization("2020-04-30")).toBeNull();
    expect(await getCreditUtilization("2020-05-31")).not.toBeNull();
    expect(await getCreditUtilization(AS_OF)).toBeNull();
  });

  it("uses the limit and balance of the end date, not later ones", async () => {
    await createAccount("Card", {
      ledger: [["2020-01-10", "-500.00"], ["2020-07-01", "-9000.00"]],
      terms: [
        ["2020-01-10", null, "4000.00"],
        ["2020-06-15", null, "4500.00"],
        ["2020-07-01", null, "9000.00"],
      ],
    });
    await createAccount("Closed", {
      closedDate: AS_OF,
      ledger: [["2020-01-10", "-60.00"]],
      terms: [["2020-01-10", null, "700.00"]],
    });
    expect(await getCreditUtilization("2020-06-14")).toMatchObject({
      overall: { owed: 560, limit: 4700, available: 4140 },
    });
    expect(await getCreditUtilization(AS_OF)).toMatchObject({
      overall: { owed: 500, limit: 4500, available: 4000 },
    });
    // $9,500 of $9,000.
    expect(await getCreditUtilization("2020-07-01")).toMatchObject({
      overall: { owed: 9500, limit: 9000, available: 0 },
    });
  });

  it("uses today's limit and balance with no end date", CROSSES_MIDNIGHT, async () => {
    const { today, yesterday } = await databaseDays();
    const card = await createAccount("Card", {
      ledger: [["2020-01-10", "-500.00"], [today, "-20.00"]],
      terms: [
        [yesterday, null, "4000.00"],
        [today, null, "4500.00"],
      ],
    });
    await createAccount("Closed today", {
      closedDate: today,
      ledger: [["2020-01-10", "-60.00"]],
      terms: [["2020-01-10", null, "700.00"]],
    });
    expect(await getCreditUtilization(undefined)).toMatchObject({
      overall: { owed: 520, limit: 4500, available: 3980 },
      lines: [{ accountId: card }],
    });
  });
});
