import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalanceHistory, accounts, accountTerms, transactions } from "@/drizzle/schema";
import { EXPENSE_TYPE } from "@/lib/constants/reference-ids";
import { getDebtPositions } from "@/lib/queries/debt-cost";
import {
  LIABILITY_CURRENT_CATEGORY_ID,
  LIABILITY_NON_CURRENT_CATEGORY_ID,
} from "@/lib/queries/liability-categories";
import { rebuildAccountBalance } from "@/lib/queries/rebuild-balance";

// Issue #598: what the debt cost and utilization figures read. Dated in 2020,
// before the mock data's liabilities have balances, except the cases with no
// end date. Balances come from real transactions through
// rebuildAccountBalance(). The figures are made up.

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability
const TYPE_MORTGAGE = 17; // Non-current Liability
const CATEGORY = 1; // transaction_categories row guaranteed by vitest-setup.ts

const PREFIX = "Debt Cost Test";
const AS_OF = "2020-06-30";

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
  await db.delete(transactions).where(inArray(transactions.accountId, own));
  await db.delete(accountBalanceHistory).where(inArray(accountBalanceHistory.accountId, own));
  await db.delete(accounts).where(like(accounts.accountName, `${PREFIX}%`));
}

beforeEach(clear);
afterEach(clear);

/** An account with its ledger, `[date, amount]`, and its terms, `[from, APR, limit]`. */
async function createAccount(
  name: string,
  fields: {
    typeId?: number;
    closedDate?: string;
    ledger: [date: string, amount: string][];
    terms?: [effectiveOn: string, apr: string | null, creditLimit: string | null][];
  }
): Promise<number> {
  const [{ accountId }] = await db
    .insert(accounts)
    .values({
      accountName: `${PREFIX} ${name}`,
      accountTypeId: fields.typeId ?? TYPE_CREDIT_CARD,
      closedDate: fields.closedDate,
    })
    .returning({ accountId: accounts.accountId });
  await db.insert(transactions).values(
    fields.ledger.map(([transactionDate, amount]) => ({
      transactionDescription: "debt cost test",
      transactionDate,
      accountId,
      amount,
      transactionTypeId: EXPENSE_TYPE.id,
      transactionCategoryId: CATEGORY,
    }))
  );
  for (const [effectiveOn, apr, creditLimit] of fields.terms ?? []) {
    await db.insert(accountTerms).values({ accountId, effectiveOn, apr, creditLimit });
  }
  await rebuildAccountBalance(db, accountId);
  return accountId;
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
        asOf: AS_OF,
      },
      {
        accountId: mortgage,
        accountName: `${PREFIX} Mortgage`,
        categoryId: LIABILITY_NON_CURRENT_CATEGORY_ID,
        balance: -199100,
        statedApr: 6.125,
        creditLimit: null,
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

  it("reads the latest balance and today's terms with no end date", CROSSES_MIDNIGHT, async () => {
    const { rows } = await db.execute<{ today: string; yesterday: string; tomorrow: string }>(
      sql`SELECT CURRENT_DATE::text AS today, (CURRENT_DATE - 1)::text AS yesterday,
                 (CURRENT_DATE + 1)::text AS tomorrow`
    );
    const [{ today, yesterday, tomorrow }] = rows;
    const card = await createAccount("Card", {
      ledger: [["2020-01-10", "-500.00"], [today, "-20.00"]],
      terms: [
        [yesterday, "19.990", "4000.00"],
        [today, "22.490", "4500.00"],
      ],
    });
    // Its last balance is yesterday's, which is still its latest one.
    const closed = await createAccount("Closed today", {
      closedDate: today,
      ledger: [["2020-01-10", "-60.00"]],
    });
    const lastBalance = await db.execute(sql`
      SELECT MAX(balance_date)::text AS day FROM account_balance_history WHERE account_id = ${closed}
    `);
    expect(lastBalance.rows).toEqual([{ day: yesterday }]);
    // Open, but not carried forward yet: its latest row is yesterday's too.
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

    expect(await positions()).toEqual([
      expect.objectContaining({
        accountId: card,
        balance: -520,
        statedApr: 22.49,
        creditLimit: 4500,
        asOf: today,
      }),
      // As of today, not the day of the balance it was read from.
      expect.objectContaining({ accountId: noRowToday, balance: -75, asOf: today }),
    ]);

    // An end date needs a row on that day, not an earlier one.
    expect(await positions(today)).toEqual([expect.objectContaining({ accountId: card })]);
    expect(await positions(tomorrow)).toEqual([]);
  });
});
