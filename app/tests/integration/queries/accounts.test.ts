import { afterEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { accounts } from "@/drizzle/schema";
import {
  CURRENT_LIABILITY_CATEGORY,
  NON_CURRENT_LIABILITY_CATEGORY,
} from "@/lib/constants/reference-ids";
import { getAccountById, getAccountTypes } from "@/lib/queries/accounts";
import { deleteTestAccounts } from "../account-cleanup";

// What the account form reads for a loan's terms (Issue #600): each type's
// category, and the account's own terms. Every figure and date is made up.

// Types from init-db/seeds/finances-test-mock-data.sql.
const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability
const TYPE_MORTGAGE = 17; // Long-term Liability
const CATEGORY_CURRENT_ASSET = 1;

const createdAccountIds: number[] = [];

afterEach(() => deleteTestAccounts(createdAccountIds));

describe("getAccountTypes", () => {
  it.each([
    ["an asset", TYPE_CHECKING, CATEGORY_CURRENT_ASSET],
    ["a current liability", TYPE_CREDIT_CARD, CURRENT_LIABILITY_CATEGORY.id],
    ["a long-term liability", TYPE_MORTGAGE, NON_CURRENT_LIABILITY_CATEGORY.id],
  ])("gives the category of %s", async (_name, id, categoryId) => {
    expect((await getAccountTypes()).find((type) => type.id === id)).toMatchObject({ categoryId });
  });
});

describe("getAccountById", () => {
  it.each([
    ["both loan terms", { originalPrincipal: "245000.00", maturityDate: "2050-01-10" }],
    ["an original principal alone", { originalPrincipal: "245000.00", maturityDate: null }],
    ["a maturity date alone", { originalPrincipal: null, maturityDate: "2050-01-10" }],
  ])("gives %s", async (_name, terms) => {
    const [{ id }] = await db
      .insert(accounts)
      .values({ accountName: "Account Read Test", accountTypeId: TYPE_MORTGAGE, ...terms })
      .returning({ id: accounts.accountId });
    createdAccountIds.push(id);

    expect(await getAccountById(id)).toMatchObject(terms);
  });
});
