import { describe, it, expect } from "vitest";
import { readAmount } from "@/lib/forms/amount";
import { accountFormSchema } from "@/lib/validations/account";
import { budgetTotalFormSchema } from "@/lib/validations/budget";
import { liabilityTermsFormSchema } from "@/lib/validations/liability-terms";
import { transactionFieldShapes } from "@/lib/validations/transaction";

// Issue #624: an amount field rewrites only what it can read in full. The
// tables are the spec's.

const amountSchemas = {
  transaction: transactionFieldShapes.amount,
  account: accountFormSchema.shape.initialBalance,
  budget: budgetTotalFormSchema.shape.amount,
  "liability terms": liabilityTermsFormSchema.shape.creditLimit,
};

describe("readAmount()", () => {
  it.each([
    ["$1,234.56", "1234.56"],
    ["1,234.56", "1234.56"],
    ["+$1,234.56", "1234.56"],
    ["1234.5", "1234.50"],
    ["-50", "-50.00"],
    ["-$50", "-50.00"],
    ["$-50", "-50.00"],
    // U+2212, the minus sign web pages and statements use.
    ["\u221250", "-50.00"],
    ["$\u221250", "-50.00"],
    [".5", "0.50"],
    ["5.", "5.00"],
    ["$ 5", "5.00"],
    [" 5 ", "5.00"],
    ["0", "0.00"],
    ["-0", "0.00"],
    ["9999999999999.99", "9999999999999.99"],
    ["-9,999,999,999,999.99", "-9999999999999.99"],
  ])("reads %j as %s, which the schema takes and it reads back unchanged", (text, amount) => {
    expect(readAmount(text)).toBe(amount);
    expect(transactionFieldShapes.amount.safeParse(amount).success).toBe(true);
    expect(readAmount(amount)).toBe(amount);
  });

  it.each([
    "10k",
    "50 USD",
    "7500,50",
    "1.234,56",
    "(50.00)",
    "50-",
    "\u201350", // An en dash, not a minus.
    "12-5",
    "1.2.3",
    "1e3",
    "1.005",
    "12.3456",
    "1,23",
    "12,34,567",
    "1234,567",
    "0,123",
    "1 234.56",
    "50 - 10",
    "abc",
    "$",
    "-",
    ".",
    "  ",
    "12345678901234",
    "12,345,678,901,234",
  ])("doesn't read %j, which every schema refuses as typed", (text) => {
    expect(readAmount(text)).toBeNull();
    for (const [name, schema] of Object.entries(amountSchemas)) {
      expect(schema.safeParse(text).success, name).toBe(false);
    }
  });

  it("doesn't read an empty field as an amount", () => {
    expect(readAmount("")).toBeNull();
  });
});
