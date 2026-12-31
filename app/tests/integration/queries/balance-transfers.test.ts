import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { db } from "@/lib/db";
import {
  accounts,
  accountBalanceHistory,
  accountTerms,
  balanceTransfers,
  transactionCategories,
  transactions,
} from "@/drizzle/schema";
import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { rebuildAccountBalance } from "@/lib/queries/rebuild-balance";
import {
  getActiveBalanceTransfers,
  getBalanceTransferCandidates,
  getBalanceTransfersForAccount,
} from "@/lib/queries/balance-transfers";
import {
  getDebtServiceSummary,
  getDebtWaterfall,
  getLiabilityAllocation,
  getLiabilityPerformance,
} from "@/lib/queries/liabilities-drilldown";
import { getAccountingPeriodTotals } from "@/lib/queries/accounting";
import { DAYS_PER_MONTH } from "@/lib/metrics/balance-transfer-payoff";
import { buildDebtMixTiles } from "@/components/dashboard/debt-mix-tiles";
import { deleteTestAccounts } from "../account-cleanup";

// Issues #417 and #427. Dated in 2020, outside the mock-data window, so every
// query here sees only the rows this file inserts. Balances come from real
// transactions through rebuildAccountBalance(), so the paces and the balance
// split are measured the way the page measures them. All figures are
// synthetic.

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability
const INTERNAL_TRANSFER = 1;
const EXPENSE = 2;
// Guaranteed by vitest-setup.ts, with the "Debt — interest paid" and
// "Debt — interest accrued" roles.
const INTEREST_PAID = 13;
const INTEREST_ACCRUED = 14;

const POSTING_DATE = "2020-03-01";
const FEE_DATE = "2020-03-04";
const PROMO_END = "2021-09-01";
const RANGE_FROM = "2020-01-01";
const AS_OF = "2020-12-31";

const createdAccountIds: number[] = [];
const createdTxIds: number[] = [];
const createdCategoryIds: number[] = [];

async function createAccount(name: string, accountTypeId: number): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId })
    .returning({ accountId: accounts.accountId });
  createdAccountIds.push(row.accountId);
  return row.accountId;
}

async function insertTx(fields: {
  accountId: number;
  date: string;
  amount: string;
  categoryId: number;
  typeId?: number;
  relatedAccountId?: number;
  description?: string;
}): Promise<number> {
  const [row] = await db
    .insert(transactions)
    .values({
      transactionDescription: fields.description ?? "bt test",
      transactionDate: fields.date,
      accountId: fields.accountId,
      amount: fields.amount,
      relatedAccountId: fields.relatedAccountId ?? null,
      transactionTypeId: fields.typeId ?? EXPENSE,
      transactionCategoryId: fields.categoryId,
    })
    .returning({ transactionId: transactions.transactionId });
  createdTxIds.push(row.transactionId);
  return row.transactionId;
}

interface Scenario {
  source: number;
  card: number;
  revolving: number;
  checking: number;
  posting: number;
  fee: number;
  category: number;
}

/**
 * Card A (source) transfers $3,000 to card B on Mar 1, 2020, with a $90 fee
 * three days later and $250 monthly payments from Apr 1. Card C revolves on
 * the same account type, so the type has both kinds of debt.
 */
async function buildScenario(link = true): Promise<Scenario> {
  const [cat] = await db
    .insert(transactionCategories)
    .values({ transactionCategory: `BT test category ${Date.now()}` })
    .returning({ id: transactionCategories.transactionCategoryId });
  createdCategoryIds.push(cat.id);
  const category = cat.id;

  const source = await createAccount("BT Test - Card A", TYPE_CREDIT_CARD);
  const card = await createAccount("BT Test - Card B", TYPE_CREDIT_CARD);
  const revolving = await createAccount("BT Test - Card C", TYPE_CREDIT_CARD);
  const checking = await createAccount("BT Test - Checking", TYPE_CHECKING);

  await insertTx({ accountId: source, date: "2020-01-10", amount: "-4000.00", categoryId: category });
  await insertTx({ accountId: card, date: "2020-01-10", amount: "-500.00", categoryId: category });
  await insertTx({ accountId: revolving, date: "2020-01-10", amount: "-700.00", categoryId: category });
  await insertTx({ accountId: checking, date: "2020-01-10", amount: "9000.00", categoryId: category });

  await insertTx({
    accountId: source, date: POSTING_DATE, amount: "3000.00", categoryId: category,
    typeId: INTERNAL_TRANSFER, relatedAccountId: card,
  });
  const posting = await insertTx({
    accountId: card, date: POSTING_DATE, amount: "-3000.00", categoryId: category,
    typeId: INTERNAL_TRANSFER, relatedAccountId: source, description: "Balance transfer",
  });
  const fee = await insertTx({
    accountId: card, date: FEE_DATE, amount: "-90.00", categoryId: category,
    description: "Balance transfer fee",
  });

  for (let m = 4; m <= 12; m++) {
    const date = `2020-${String(m).padStart(2, "0")}-01`;
    await insertTx({ accountId: checking, date, amount: "-250.00", categoryId: category, typeId: INTERNAL_TRANSFER, relatedAccountId: card });
    await insertTx({ accountId: card, date, amount: "250.00", categoryId: category, typeId: INTERNAL_TRANSFER, relatedAccountId: checking });
  }

  for (const id of [source, card, revolving, checking]) {
    await rebuildAccountBalance(db, id);
  }

  if (link) await linkTransfer(posting, fee);
  return { source, card, revolving, checking, posting, fee, category };
}

async function linkTransfer(posting: number, fee: number | null, promoEndDate = PROMO_END, promoApr = "0") {
  const [row] = await db
    .insert(balanceTransfers)
    .values({ transferTransactionId: posting, feeTransactionId: fee, promoEndDate, promoApr })
    .returning({ id: balanceTransfers.balanceTransferId });
  return row.id;
}

/**
 * Adds a $600 transfer to card B on Apr 15, 2020, on a promo that ends on
 * Jan 15, 2021, before the scenario's own. Payments reach it first, once the
 * card's $500 of earlier debt is cleared (by May 1), so the Jun, Jul and Aug
 * payments pay it off on Aug 1. The rest of that payment ($150) and the four
 * after it reach the scenario's transfer, which is left with
 * 3,090 - 1,150 = 1,940: all of the card's debt.
 */
async function addPaidOffTransfer(s: Scenario) {
  const posting = await insertTx({
    accountId: s.card, date: "2020-04-15", amount: "-600.00", categoryId: s.category,
    typeId: INTERNAL_TRANSFER, relatedAccountId: s.source,
  });
  await rebuild(s.card);
  const paidOff = await linkTransfer(posting, null, "2021-01-15");
  const [{ id: transferId }] = await db
    .select({ id: balanceTransfers.balanceTransferId })
    .from(balanceTransfers)
    .where(eq(balanceTransfers.transferTransactionId, s.posting));
  return { ...s, paidOff, transferId };
}

/**
 * Pays card B's transfer off on Dec 15, 2020 ($1,340, all that is left of it),
 * then spends $300 on the card on Dec 20. The transfer is still active, with
 * nothing left on it, and the card owes only the purchase.
 */
async function payOffAndSpend(s: Scenario) {
  await insertTx({
    accountId: s.card, date: "2020-12-15", amount: "1340.00", categoryId: s.category,
    typeId: INTERNAL_TRANSFER, relatedAccountId: s.checking,
  });
  await insertTx({ accountId: s.card, date: "2020-12-20", amount: "-300.00", categoryId: s.category });
  await rebuild(s.card);
  return s;
}

async function rebuild(...ids: number[]) {
  for (const id of ids) await rebuildAccountBalance(db, id);
}

afterEach(async () => {
  if (createdTxIds.length > 0) {
    // Transfers first: the posting's FK is RESTRICT.
    await db
      .delete(balanceTransfers)
      .where(
        or(
          inArray(balanceTransfers.transferTransactionId, createdTxIds),
          inArray(balanceTransfers.feeTransactionId, createdTxIds)
        )
      );
    await db.delete(transactions).where(inArray(transactions.transactionId, createdTxIds));
    createdTxIds.length = 0;
  }
  await deleteTestAccounts(createdAccountIds);
  if (createdCategoryIds.length > 0) {
    await db
      .delete(transactionCategories)
      .where(inArray(transactionCategories.transactionCategoryId, createdCategoryIds));
    createdCategoryIds.length = 0;
  }
});

const onCard = async (card: number, dateFrom: string, dateTo?: string) =>
  (await getActiveBalanceTransfers(dateFrom, dateTo)).filter((t) => t.accountId === card);

// ────────────────────────────────────────────────────────────────────
// getActiveBalanceTransfers
// ────────────────────────────────────────────────────────────────────

describe("getActiveBalanceTransfers", () => {
  it("reads the card, amount, source and start date from the posting", async () => {
    const s = await buildScenario();
    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);

    expect(row).toBeDefined();
    expect(row.accountName).toBe("BT Test - Card B");
    expect(row.asOf).toBe(AS_OF);
    expect(row.transfer).toMatchObject({
      sourceAccountName: "BT Test - Card A",
      postingDate: POSTING_DATE,
      transferredAmount: 3000,
      feeAmount: 90,
      promoEndDate: PROMO_END,
      promoApr: 0,
    });
    // The card owes -500 - 3000 - 90 + 9 × 250 = 1,340. The $500 owed before
    // the transfer was cleared by the first two payments, so all of it is
    // left on the transfer.
    expect(row.owed).toBe(1340);
    expect(row.aheadOfIt).toBe(0);
    expect(row.monthsRemaining).toBe(9);
  });

  it("measures the 3-month pace from balance history, leaving out the linked posting and fee", async () => {
    const s = await buildScenario();
    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);

    // Trailing 3 months: Sep 30 → Dec 31 (92 days), three $250 payments.
    expect(row.threeMonthPace).toBeCloseTo((750 / 92) * DAYS_PER_MONTH, 6);
    // Range: from the posting (Mar 1) → Dec 31, 305 days. Nine payments, and
    // the fee is taken back out, so it reads as paydown only.
    expect(row.rangePace).toBeCloseTo((2250 / 305) * DAYS_PER_MONTH, 6);
  });

  // The days before it are still stored, since saving the date rebuilds nothing (Issue #711).
  it("measures no pace from a day before the card's opened date", async () => {
    const s = await buildScenario();
    const [before] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(before.rangePace).not.toBeNull();

    await db.update(accounts).set({ openedDate: "2020-06-01" }).where(eq(accounts.accountId, s.card));
    const [after] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(after).toEqual({ ...before, rangePace: null });
  });

  // A known limitation (docs/database.md): the replay starts on the first day the card counts.
  it("takes payments made before the card's opened date off the soonest-ending transfer", async () => {
    const card = await createAccount("BT Test - Opened later", TYPE_CREDIT_CARD);
    const post = (date: string, amount: string) =>
      insertTx({ accountId: card, date, amount, categoryId: INTEREST_PAID });
    const first = await post("2020-01-01", "-1000.00");
    await post("2020-05-01", "800.00");
    const second = await post("2020-06-01", "-500.00");
    await rebuild(card);
    await linkTransfer(first, null, "2021-12-01");
    await linkTransfer(second, null, "2021-03-01");
    const owed = async () => (await onCard(card, RANGE_FROM, AS_OF)).map((t) => t.owed);
    expect(await owed()).toEqual([500, 200]);

    await db.update(accounts).set({ openedDate: "2020-07-01" }).where(eq(accounts.accountId, card));
    expect(await owed()).toEqual([0, 700]);
  });

  it("counts the posting day and not the end day", async () => {
    const s = await buildScenario();

    expect(await onCard(s.card, RANGE_FROM, "2020-02-29")).toHaveLength(0);
    const [onPostingDay] = await onCard(s.card, RANGE_FROM, POSTING_DATE);
    expect(onPostingDay).toBeDefined();
    // Too new to project on day one.
    expect(onPostingDay.status).toEqual({ kind: "too_new" });

    expect(await onCard(s.card, RANGE_FROM, "2021-08-31")).toHaveLength(1);
    expect(await onCard(s.card, RANGE_FROM, PROMO_END)).toHaveLength(0);
  });

  it("follows edits to the posting's amount and date", async () => {
    const s = await buildScenario();
    await db
      .update(transactions)
      .set({ amount: "-3500.00", transactionDate: "2020-05-01" })
      .where(eq(transactions.transactionId, s.posting));
    await rebuild(s.card);

    expect(await onCard(s.card, RANGE_FROM, "2020-04-15")).toHaveLength(0);
    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.transfer.transferredAmount).toBe(3500);
    expect(row.transfer.postingDate).toBe("2020-05-01");
  });

  it("drops a posting moved to an asset account", async () => {
    const s = await buildScenario();
    await db
      .update(transactions)
      .set({ accountId: s.checking })
      .where(eq(transactions.transactionId, s.posting));
    await rebuild(s.card, s.checking);

    const all = await getActiveBalanceTransfers(RANGE_FROM, AS_OF);
    expect(all.find((t) => t.accountId === s.card)).toBeUndefined();
    expect(all.find((t) => t.accountId === s.checking)).toBeUndefined();
  });

  it("drops a posting edited into a credit", async () => {
    const s = await buildScenario();
    await db
      .update(transactions)
      .set({ amount: "3000.00" })
      .where(eq(transactions.transactionId, s.posting));
    await rebuild(s.card);

    expect(await onCard(s.card, RANGE_FROM, AS_OF)).toHaveLength(0);
  });

  it("reads a fee moved to another account as unlinked", async () => {
    const s = await buildScenario();
    await db
      .update(transactions)
      .set({ accountId: s.revolving })
      .where(eq(transactions.transactionId, s.fee));
    await rebuild(s.card, s.revolving);

    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.transfer.feeAmount).toBeNull();
  });

  it("shows External when the posting has no related account", async () => {
    const s = await buildScenario();
    await db
      .update(transactions)
      .set({ relatedAccountId: null })
      .where(eq(transactions.transactionId, s.posting));

    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.transfer.sourceAccountName).toBeNull();
  });

  it("gives each of a card's overlapping transfers its own row, splitting the balance between them", async () => {
    const s = await buildScenario();
    // $800 more on Jun 1, the same day as a $250 payment, on a longer promo.
    const second = await insertTx({
      accountId: s.card, date: "2020-06-01", amount: "-800.00", categoryId: s.category,
      typeId: INTERNAL_TRANSFER, relatedAccountId: s.source,
    });
    await rebuild(s.card);
    await linkTransfer(second, null, "2022-06-01");

    const rows = await onCard(s.card, RANGE_FROM, AS_OF);
    // The first transfer ends sooner, so the payments after Jun 1 all reach
    // it: 3,090 - 250 (the Jun 1 payment, once the $500 was cleared) - 6 × 250.
    expect(rows.map((r) => [r.transfer.promoEndDate, r.owed, r.aheadOfIt])).toEqual([
      [PROMO_END, 1340, 0],
      ["2022-06-01", 800, 1340],
    ]);
    // Pace is the card's, on both rows.
    expect(rows[0].threeMonthPace).toBe(rows[1].threeMonthPace);
  });

  it("reads an earlier-ending transfer as paid off once the payments have cleared it", async () => {
    const s = await addPaidOffTransfer(await buildScenario());
    const rows = await onCard(s.card, RANGE_FROM, AS_OF);

    expect(rows.map((r) => r.transfer.balanceTransferId)).toEqual([s.paidOff, s.transferId]);
    expect(rows[0]).toMatchObject({
      owed: 0,
      requiredPerMonth: null,
      threeMonthPace: null,
      projectedAtExpiry: null,
      status: { kind: "paid_off" },
    });
    // It no longer sets the deadline: the other transfer is judged on its own
    // end date, nine months out, rather than "Expires in 15 days".
    expect(rows[1].owed).toBe(1940);
    expect(rows[1].monthsRemaining).toBe(9);
    expect(rows[1].requiredPerMonth).toBeCloseTo(1940 / 9, 10);
    expect(rows[1].status.kind).not.toBe("expiring");
  });
});

// Issue #599. The projection itself is unit-tested; these cover what is read.
describe("getActiveBalanceTransfers with the card's APR", () => {
  /** Changes to an account's terms, `[from, APR]`. */
  const setTerms = (accountId: number, ...changes: [effectiveOn: string, apr: string | null][]) =>
    db.insert(accountTerms).values(
      // A limit too, so that a cleared APR is still a change in force.
      changes.map(([effectiveOn, apr]) => ({ accountId, effectiveOn, apr, creditLimit: "9000.00" }))
    );

  /** Adds `[date, amount, category]` charges to an account. */
  async function addCharges(
    accountId: number,
    ...charges: [date: string, amount: string, categoryId: number][]
  ) {
    for (const [date, amount, categoryId] of charges) {
      await insertTx({ accountId, date, amount, categoryId });
    }
    await rebuild(accountId);
  }

  /** The scenario with $300 of purchases, which are paid ahead of the transfer. */
  async function withPurchases() {
    const s = await buildScenario();
    await addCharges(s.card, ["2020-12-20", "-300.00", s.category]);
    return s;
  }

  it("charges non-promo debt the card's APR", async () => {
    const s = await withPurchases();
    // $1,340 at 0% and $300, over 9 months.
    const [without] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(without.requiredPerMonth).toBeCloseTo(182.22, 2);

    await setTerms(s.card, ["2020-01-10", "24.990"]);
    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.requiredPerMonth).toBeCloseTo(183.2, 2);
    expect(row.otherDebt).toEqual({ owed: 300, apr: 24.99 });
    // No interest was recorded, so none is added to the pace.
    expect(row.interestPaid).toBeNull();
    expect(row.threeMonthPace).toBe(without.threeMonthPace);
  });

  it("reads an APR of 0% as a rate", async () => {
    const s = await withPurchases();
    await setTerms(s.card, ["2020-01-10", "0"]);
    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.otherDebt).toEqual({ owed: 300, apr: 0 });
    expect(row.requiredPerMonth).toBeCloseTo(182.22, 2);
  });

  it.each<{ name: string; changes: [string, string | null][] }>([
    { name: "is first dated after the range", changes: [["2021-01-01", "24.990"]] },
    { name: "was cleared", changes: [["2020-01-10", "24.990"], ["2020-12-31", null]] },
  ])("changes nothing when the APR $name", async ({ changes }) => {
    const s = await withPurchases();
    await addCharges(s.card, ["2020-12-20", "-75.00", INTEREST_ACCRUED]);
    const before = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(before).toMatchObject([{ otherDebt: null, interestPaid: null }]);

    await setTerms(s.card, ...changes);
    expect(await onCard(s.card, RANGE_FROM, AS_OF)).toEqual(before);
  });

  it("uses the APR in force on the range's last day", async () => {
    const s = await buildScenario();
    // Enough that some is still owed on both days.
    await addCharges(s.card, ["2020-06-15", "-5000.00", s.category]);
    await setTerms(
      s.card,
      ["2020-02-01", "19.990"],
      ["2020-10-01", "24.990"],
      ["2021-01-01", "29.990"]
    );
    const aprOn = async (dateTo: string) =>
      (await onCard(s.card, RANGE_FROM, dateTo))[0].otherDebt?.apr;
    expect(await aprOn("2020-09-30")).toBe(19.99);
    expect(await aprOn("2020-10-01")).toBe(24.99);
    expect(await aprOn(AS_OF)).toBe(24.99);
  });

  // The query reads CURRENT_DATE again, so a run across midnight UTC can differ.
  it("uses today's APR and interest with no end date", { retry: 1 }, async () => {
    const { rows } = await db.execute<{ today: string; yesterday: string }>(
      sql`SELECT CURRENT_DATE::text AS today, (CURRENT_DATE - 1)::text AS yesterday`
    );
    const [{ today, yesterday }] = rows;
    const s = await buildScenario(false);
    await linkTransfer(s.posting, s.fee, "2099-01-01");
    await addCharges(s.card, [today, "-75.00", INTEREST_ACCRUED]);
    await setTerms(s.card, [yesterday, "19.990"], [today, "24.990"]);

    const [row] = await onCard(s.card, RANGE_FROM);
    expect(row.asOf).toBe(today);
    expect(row.otherDebt).toEqual({ owed: 75, apr: 24.99 });
    // $75 over the 3-month window, 89 to 92 days.
    expect(row.interestPaid).toBeGreaterThan(24.8);
    expect(row.interestPaid).toBeLessThan(25.7);
  });

  it("adds the interest recorded on each card to its own pace, and no other charge", async () => {
    const s = await withPurchases();
    await addCharges(
      s.card,
      ["2020-12-20", "-75.00", INTEREST_ACCRUED],
      // Another debt role, and a payment that cancels it, so the balance stays put.
      ["2020-12-20", "-40.00", INTEREST_PAID],
      ["2020-12-20", "40.00", s.category]
    );
    await setTerms(s.card, ["2020-01-10", "24.990"]);
    // A second promo card: $1,000 on Oct 15, on top of the $700 it owed.
    const second = await insertTx({
      accountId: s.revolving, date: "2020-10-15", amount: "-1000.00", categoryId: s.category,
      typeId: INTERNAL_TRANSFER, relatedAccountId: s.source,
    });
    await linkTransfer(second, null);
    await addCharges(s.revolving, ["2020-12-20", "-50.00", INTEREST_ACCRUED]);
    await setTerms(s.revolving, ["2020-01-10", "19.990"]);

    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.otherDebt).toEqual({ owed: 375, apr: 24.99 });
    expect(row.interestPaid).toBeCloseTo(24.82, 2);
    expect(row.requiredPerMonth).toBeCloseTo(191.87, 2);
    expect(row.projectedAtExpiry).toBeCloseTo(389.53, 2);
    // 191.87 needed, less the 124.08 pace, less the 24.82 of interest.
    expect(row.threeMonthPace).toBeCloseTo(124.08, 2);
    expect(row.status).toEqual({ kind: "behind", shortPerMonth: expect.closeTo(42.98, 2) });

    const [other] = await onCard(s.revolving, RANGE_FROM, AS_OF);
    expect(other.otherDebt).toEqual({ owed: 750, apr: 19.99 });
    // Its window starts on its posting, 77 days earlier.
    expect(other.interestPaid).toBeCloseTo((50 / 77) * DAYS_PER_MONTH, 6);
  });

  it("counts interest from the day after the window starts through its last day", async () => {
    const s = await buildScenario();
    await setTerms(s.card, ["2020-01-10", "24.990"]);
    await addCharges(
      s.card,
      ["2020-09-30", "-10.00", INTEREST_ACCRUED],
      ["2020-10-01", "-20.00", INTEREST_ACCRUED],
      [AS_OF, "-40.00", INTEREST_ACCRUED],
      ["2021-01-01", "-80.00", INTEREST_ACCRUED]
    );
    const [row] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(row.interestPaid).toBeCloseTo((60 / 92) * DAYS_PER_MONTH, 6);
  });

  it("doesn't count the transfer's own fee as interest", async () => {
    const s = await buildScenario();
    await setTerms(s.card, ["2020-01-10", "24.990"]);
    await db
      .update(transactions)
      .set({ transactionCategoryId: INTEREST_ACCRUED })
      .where(eq(transactions.transactionId, s.fee));
    await addCharges(s.card, ["2020-05-10", "-75.00", INTEREST_ACCRUED]);

    // The window runs from the posting on Mar 1, 75 days, so it holds the $90
    // fee of Mar 4 too. Only the $75 counts.
    const [row] = await onCard(s.card, RANGE_FROM, "2020-05-15");
    expect(row.interestPaid).toBeCloseTo((75 / 75) * DAYS_PER_MONTH, 6);
  });
});

// ────────────────────────────────────────────────────────────────────
// The debt-mix split and the performance badge
// ────────────────────────────────────────────────────────────────────

describe("getLiabilityAllocation promo split", () => {
  const creditCardType = async (asOf: string) => {
    const data = await getLiabilityAllocation(asOf);
    return data.byCategory
      .flatMap((c) => c.children)
      .find((c) => c.accountTypeId === TYPE_CREDIT_CARD);
  };

  it("reports the promotional share of a type with an active promo", async () => {
    await buildScenario();
    const type = await creditCardType(AS_OF);

    // A: -4000 + 3000; B: -1340; C: -700.
    expect(type?.value).toBe(-3040);
    expect(type?.hasActivePromo).toBe(true);
    expect(type?.promoValue).toBe(-1340);
  });

  it("reverts to revolving once the promo has ended", async () => {
    await buildScenario();
    const type = await creditCardType(PROMO_END);

    expect(type?.value).toBe(-3040);
    expect(type).not.toHaveProperty("hasActivePromo");
    expect(type).not.toHaveProperty("promoValue");
  });

  it("does not split before the posting date", async () => {
    await buildScenario();
    const type = await creditCardType("2020-02-29");
    expect(type).not.toHaveProperty("hasActivePromo");
  });

  // Issue #427: the "balance transfer" half is what is left on the transfer,
  // not the card's whole balance.
  it("counts only what is left on the transfer, leaving the card's purchases revolving", async () => {
    const s = await buildScenario();
    // A $400 purchase on Nov 15. The Dec 1 payment goes to it first.
    await insertTx({ accountId: s.card, date: "2020-11-15", amount: "-400.00", categoryId: s.category });
    await rebuild(s.card);

    // 3,090 less the six payments (Jun–Nov) that reached the transfer.
    const [tracked] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(tracked).toMatchObject({ owed: 1590, aheadOfIt: 150 });

    const data = await getLiabilityAllocation(AS_OF);
    const type = data.byCategory
      .flatMap((c) => c.children)
      .find((c) => c.accountTypeId === TYPE_CREDIT_CARD);
    // A: -1000; B: -1740, of which 150 is the purchase; C: -700.
    expect(type?.value).toBe(-3440);
    expect(type?.promoValue).toBe(-tracked.owed);

    const tiles = buildDebtMixTiles(data).filter((t) => t.accountTypeId === TYPE_CREDIT_CARD);
    expect(tiles.map((t) => [t.segment, t.value])).toEqual([
      ["revolving", -1850],
      ["balance_transfer", -1590],
    ]);
  });

  it("counts only the later transfer once the earlier one is paid off", async () => {
    await addPaidOffTransfer(await buildScenario());
    const type = await creditCardType(AS_OF);
    expect(type?.promoValue).toBe(-1940);
  });

  it("does not split a type whose active transfers are all paid off", async () => {
    await payOffAndSpend(await buildScenario());
    const type = await creditCardType(AS_OF);

    expect(type?.value).toBe(-2000); // A: -1000; B: -300 of purchases; C: -700
    expect(type).not.toHaveProperty("hasActivePromo");
    expect(type).not.toHaveProperty("promoValue");
  });
});

describe("getLiabilityPerformance activePromo", () => {
  const accountRow = async (dateFrom: string, dateTo: string, accountId: number) => {
    const data = await getLiabilityPerformance(dateFrom, dateTo);
    return data.categories
      .flatMap((c) => c.accountTypes)
      .flatMap((t) => t.accounts)
      .find((a) => a.accountId === accountId);
  };

  it("badges the promotional card only", async () => {
    const s = await buildScenario();

    expect((await accountRow("2020-06-30", AS_OF, s.card))?.activePromo).toEqual({
      apr: 0,
      endDate: PROMO_END,
    });
    expect(await accountRow("2020-06-30", AS_OF, s.revolving)).not.toHaveProperty(
      "activePromo"
    );
  });

  it("carries a non-zero promo APR", async () => {
    const s = await buildScenario(false);
    await linkTransfer(s.posting, s.fee, PROMO_END, "3.990");

    expect((await accountRow("2020-06-30", AS_OF, s.card))?.activePromo).toEqual({
      apr: 3.99,
      endDate: PROMO_END,
    });
  });

  it("drops the badge once the promo has ended", async () => {
    const s = await buildScenario();
    expect(await accountRow("2021-06-30", PROMO_END, s.card)).not.toHaveProperty(
      "activePromo"
    );
  });

  // Issue #427: a paid-off transfer no longer names the badge.
  it("names the later transfer once the earlier one is paid off", async () => {
    const s = await addPaidOffTransfer(await buildScenario());
    expect((await accountRow("2020-06-30", AS_OF, s.card))?.activePromo).toEqual({
      apr: 0,
      endDate: PROMO_END,
    });
  });

  it("drops the badge when every active transfer is paid off", async () => {
    const s = await payOffAndSpend(await buildScenario());
    expect(await accountRow("2020-06-30", AS_OF, s.card)).not.toHaveProperty(
      "activePromo"
    );
    // The transfer keeps its tracker row until its promo ends.
    const [tracked] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(tracked).toMatchObject({ owed: 0, aheadOfIt: 300, status: { kind: "paid_off" } });
  });
});

describe("linking a transfer", () => {
  it("changes no balance, expense or Debt Service total", async () => {
    const s = await buildScenario(false);

    const snapshot = async () => ({
      allocation: (await getLiabilityAllocation(AS_OF)).totalLiabilities,
      debtService: await getDebtServiceSummary(RANGE_FROM, AS_OF),
      waterfall: await getDebtWaterfall(RANGE_FROM, AS_OF),
      expenses: (await getAccountingPeriodTotals({ dateFrom: RANGE_FROM, dateTo: AS_OF }))
        .totalExpenses,
      balances: await db
        .select()
        .from(accountBalanceHistory)
        .where(eq(accountBalanceHistory.accountId, s.card)),
    });

    const before = await snapshot();
    await linkTransfer(s.posting, s.fee);
    const after = await snapshot();

    expect(after).toEqual(before);
  });
});

// ────────────────────────────────────────────────────────────────────
// Constraints
// ────────────────────────────────────────────────────────────────────

describe("balance_transfers constraints", () => {
  it("refuses deleting a linked posting (RESTRICT)", async () => {
    const s = await buildScenario();
    // RESTRICT raises restrict_violation (23001), not the foreign_key_violation
    // (23503) a NO ACTION key would. deleteTransaction() refuses before it gets
    // here; this is the backstop for any other writer.
    await expect(
      db.delete(transactions).where(eq(transactions.transactionId, s.posting))
    ).rejects.toMatchObject({ cause: { code: "23001" } });
  });

  it("unlinks a deleted fee (SET NULL) and keeps the transfer", async () => {
    const s = await buildScenario();
    await db.delete(transactions).where(eq(transactions.transactionId, s.fee));
    createdTxIds.splice(createdTxIds.indexOf(s.fee), 1);
    await rebuild(s.card);

    const [row] = await db
      .select()
      .from(balanceTransfers)
      .where(eq(balanceTransfers.transferTransactionId, s.posting));
    expect(row.feeTransactionId).toBeNull();
    const [tracked] = await onCard(s.card, RANGE_FROM, AS_OF);
    expect(tracked.transfer.feeAmount).toBeNull();
  });

  it("refuses linking a posting twice", async () => {
    const s = await buildScenario();
    await expect(linkTransfer(s.posting, null)).rejects.toMatchObject({
      cause: { code: "23505" },
    });
  });

  it("refuses a fee that is the posting itself", async () => {
    const s = await buildScenario(false);
    await expect(linkTransfer(s.posting, s.posting)).rejects.toMatchObject({
      cause: { code: "23514" },
    });
  });

  it("refuses an APR outside 0–100", async () => {
    const s = await buildScenario(false);
    await expect(linkTransfer(s.posting, null, PROMO_END, "100.001")).rejects.toMatchObject({
      cause: { code: "23514" },
    });
    await expect(linkTransfer(s.posting, null, PROMO_END, "-1")).rejects.toMatchObject({
      cause: { code: "23514" },
    });
  });
});

// ────────────────────────────────────────────────────────────────────
// The edit page's reads
// ────────────────────────────────────────────────────────────────────

describe("getBalanceTransfersForAccount", () => {
  it("lists the account's transfers with posting and fee facts", async () => {
    const s = await buildScenario();
    const [bt] = await getBalanceTransfersForAccount(s.card);

    expect(bt).toMatchObject({
      transferTransactionId: s.posting,
      postingDate: POSTING_DATE,
      postingDescription: "Balance transfer",
      postingAmount: -3000,
      sourceAccountName: "BT Test - Card A",
      feeTransactionId: s.fee,
      feeAmount: -90,
      promoEndDate: PROMO_END,
      promoApr: 0,
      // A 2020–21 promo is long over, so there is nothing left to track.
      isActive: false,
      remaining: null,
    });
    expect(await getBalanceTransfersForAccount(s.revolving)).toEqual([]);
  });

  it("says what is left on each active transfer today, from the same split", async () => {
    // The scenario's transfers, on promos that run until long after today.
    const s = await buildScenario(false);
    const main = await linkTransfer(s.posting, s.fee, "2099-01-01");
    const posting = await insertTx({
      accountId: s.card, date: "2020-04-15", amount: "-600.00", categoryId: s.category,
      typeId: INTERNAL_TRANSFER, relatedAccountId: s.source,
    });
    await rebuild(s.card);
    const paidOff = await linkTransfer(posting, null, "2098-01-01");

    const list = await getBalanceTransfersForAccount(s.card);
    // The same figures as addPaidOffTransfer(): the card has had no activity
    // since 2020, so today's split is Dec 31, 2020's.
    expect(list.map((t) => [t.balanceTransferId, t.isActive, t.remaining])).toEqual([
      [paidOff, true, 0],
      [main, true, 1940],
    ]);
    // And the drilldown, with no end date, agrees.
    const tracked = await onCard(s.card, RANGE_FROM);
    expect(tracked.map((t) => t.owed)).toEqual([0, 1940]);
  });
});

// Issue #711. A run across midnight UTC can see two days.
describe("transfers today, on the tracker and the edit page", { retry: 1 }, () => {
  async function databaseDays() {
    const { rows } = await db.execute<Record<"today" | "tomorrow" | "lastWeek" | "inThirty", string>>(
      sql`SELECT CURRENT_DATE::text AS today, (CURRENT_DATE + 1)::text AS tomorrow,
                 (CURRENT_DATE - 7)::text AS "lastWeek", (CURRENT_DATE + 30)::text AS "inThirty"`
    );
    return rows[0];
  }

  it("stay while the card's closed date is ahead, and go on the day", async () => {
    const { today, lastWeek, inThirty } = await databaseDays();
    const s = await buildScenario(false);
    const id = await linkTransfer(s.posting, s.fee, "2099-01-01");
    const left = async () => ({
      noEnd: (await onCard(s.card, RANGE_FROM)).map((t) => t.owed),
      endsToday: (await onCard(s.card, RANGE_FROM, today)).map((t) => t.owed),
      editPage: (await getBalanceTransfersForAccount(s.card)).map((t) => t.remaining),
    });
    const closeOn = (closedDate: string) =>
      db.update(accounts).set({ closedDate }).where(eq(accounts.accountId, s.card));
    const before = await left();
    expect(before).toEqual({ noEnd: [1340], endsToday: [1340], editPage: [1340] });

    await closeOn(inThirty);
    await db
      .delete(accountBalanceHistory)
      .where(
        and(
          eq(accountBalanceHistory.accountId, s.card),
          gt(accountBalanceHistory.balanceDate, lastWeek)
        )
      );
    expect(await left()).toEqual(before);

    await closeOn(today);
    expect(await left()).toEqual({ noEnd: [], endsToday: [], editPage: [null] });
    expect((await getBalanceTransfersForAccount(s.card))[0].balanceTransferId).toBe(id);
  });

  it("are the same for a range that ends after today", async () => {
    const { today, tomorrow } = await databaseDays();
    const s = await buildScenario(false);
    // Its promo ends the day the range does, so it's active today and not then.
    await linkTransfer(s.posting, s.fee, tomorrow);

    const endsToday = await onCard(s.card, RANGE_FROM, today);
    expect(endsToday).toMatchObject([{ asOf: today, owed: 1340 }]);
    expect(await onCard(s.card, RANGE_FROM, tomorrow)).toEqual(endsToday);
  });
});

describe("getBalanceTransferCandidates", () => {
  it("offers the card's debt-adding transactions, marking linked ones", async () => {
    const s = await buildScenario();
    const candidates = await getBalanceTransferCandidates(s.card);
    const ids = candidates.map((c) => c.transactionId);

    // The posting is a transfer type, so it is offered at any age, and the fee
    // is within 60 days after it. The 2020 opening purchase is neither.
    expect(ids).toContain(s.posting);
    expect(ids).toContain(s.fee);
    expect(candidates.every((c) => c.amount < 0)).toBe(true);
    expect(candidates.find((c) => c.transactionId === s.posting)?.linkedBalanceTransferId).not.toBeNull();
    expect(candidates).toHaveLength(2);
  });
});

// ────────────────────────────────────────────────────────────────────
// The Finances_Test fixture
// ────────────────────────────────────────────────────────────────────

describe("the Finances_Test fixture transfer", () => {
  const DISCOVER = 9;

  beforeEach(async () => {
    // Today's carry-forward row may not exist yet; the page ensures it.
    await rebuildAccountBalance(db, DISCOVER);
  });

  it("is active today, with its posting and fee linked", async () => {
    const [row] = await onCard(DISCOVER, "2020-01-01");

    expect(row).toBeDefined();
    expect(row.transfer).toMatchObject({
      sourceAccountName: "Test Credit Card - Visa",
      transferredAmount: 1200,
      feeAmount: 36,
      promoApr: 0,
    });
  });

  it("splits the Credit Card tile today", async () => {
    const data = await getLiabilityAllocation();
    const type = data.byCategory
      .flatMap((c) => c.children)
      .find((c) => c.accountTypeId === TYPE_CREDIT_CARD);
    expect(type?.hasActivePromo).toBe(true);
    expect(type?.promoValue).toBeLessThan(0);
    expect(type?.promoValue).toBeGreaterThan(type!.value);
  });
});
