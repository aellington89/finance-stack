import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import {
  BUDGET_PERIODS,
  budgetFormSchema,
  budgetStopSchema,
  budgetTotalFormSchema,
  budgetTotalStopSchema,
} from "@/lib/validations/budget";

// Issue #542, part 2: what the budget actions check before reaching the
// database (AC6). The rules that need it (the month, whether a budget is in
// force) are the actions', in tests/integration/actions/budget.test.ts.

const validForm = {
  transactionCategoryId: "3",
  period: "month",
  amount: "600",
  loadedMonth: "2026-12",
};

/** The first message for each field, the one a form shows. */
const fieldsOf = (
  schema: typeof budgetFormSchema | typeof budgetStopSchema | typeof budgetTotalFormSchema | typeof budgetTotalStopSchema,
  input: Record<string, unknown>
) => {
  const result = schema.safeParse(input);
  if (result.success) return {};
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) fields[String(issue.path[0])] ??= issue.message;
  return fields;
};

const AMOUNT_MESSAGE = "Enter a positive dollar amount (e.g. 600 or 99.50)";

describe("budgetFormSchema", () => {
  it("accepts a monthly and a yearly budget", () => {
    expect(budgetFormSchema.safeParse(validForm).success).toBe(true);
    expect(budgetFormSchema.safeParse({ ...validForm, period: "year", amount: "7200.00" }).success).toBe(true);
  });

  it.each(["600", "99.50", "99.5", "0.01", "9999999999999.99"])("accepts an amount of %j", (amount) => {
    expect(fieldsOf(budgetFormSchema, { ...validForm, amount })).toEqual({});
  });

  it.each(["0", "0.00", "-5", "-600.00", "1.234", "12,000", "$600", "1e3", "abc", " 600", "99999999999999"])(
    "refuses an amount of %j",
    (amount) => {
      expect(fieldsOf(budgetFormSchema, { ...validForm, amount }).amount).toBe(AMOUNT_MESSAGE);
    }
  );

  it("asks for an amount when it is empty", () => {
    expect(fieldsOf(budgetFormSchema, { ...validForm, amount: "" }).amount).toBe("Amount is required");
  });

  it.each(["week", "monthly", "Month", ""])("refuses a period of %j", (period) => {
    expect(fieldsOf(budgetFormSchema, { ...validForm, period }).period).toBe("Choose monthly or yearly");
  });

  it.each([
    ["", "Category is required"],
    ["0", "Invalid category"],
    ["1.5", "Invalid category"],
    ["2147483648", "Invalid category"],
  ])("refuses a category of %j", (transactionCategoryId, message) => {
    expect(fieldsOf(budgetFormSchema, { ...validForm, transactionCategoryId }).transactionCategoryId).toBe(message);
  });

  it.each(["2026-13", "2026-00", "2026-1", "26-12", "2026-12-01", ""])("refuses a loaded month of %j", (loadedMonth) => {
    expect(fieldsOf(budgetFormSchema, { ...validForm, loadedMonth }).loadedMonth).toBe(
      "Reload the page and try again"
    );
  });

  it("authors a message for every omitted field, rather than Zod's own", () => {
    expect(fieldsOf(budgetFormSchema, {})).toEqual({
      transactionCategoryId: "Category is required",
      period: "Choose monthly or yearly",
      amount: "Amount is required",
      loadedMonth: "Reload the page and try again",
    });
  });

  it("authors a message for null fields, as formData.get() yields them", () => {
    const fields = fieldsOf(budgetFormSchema, Object.fromEntries(Object.keys(validForm).map((k) => [k, null])));
    expect(Object.keys(fields).sort()).toEqual(Object.keys(validForm).sort());
    expect(Object.values(fields).every((m) => !/expected|received/i.test(m))).toBe(true);
  });
});

describe("budgetStopSchema", () => {
  it("takes the category and the loaded month only", () => {
    expect(budgetStopSchema.safeParse({ transactionCategoryId: "3", loadedMonth: "2026-12" }).success).toBe(true);
  });

  it("authors a message for every omitted field", () => {
    expect(fieldsOf(budgetStopSchema, { transactionCategoryId: null, loadedMonth: null })).toEqual({
      transactionCategoryId: "Category is required",
      loadedMonth: "Reload the page and try again",
    });
  });
});

// Issue #554: the monthly total takes an amount by the same rule, and no id or
// period: there is one total, and it's monthly.
describe("budgetTotalFormSchema", () => {
  const validTotal = { amount: "3000", loadedMonth: "2026-12" };

  it.each(["3000", "99.50", "0.01", "9999999999999.99"])("accepts an amount of %j", (amount) => {
    expect(fieldsOf(budgetTotalFormSchema, { ...validTotal, amount })).toEqual({});
  });

  it.each(["0", "-5", "1.234", "12,000", "$600", "abc", "99999999999999"])("refuses an amount of %j", (amount) => {
    expect(fieldsOf(budgetTotalFormSchema, { ...validTotal, amount }).amount).toBe(AMOUNT_MESSAGE);
  });

  it("asks for an amount when it is empty", () => {
    expect(fieldsOf(budgetTotalFormSchema, { ...validTotal, amount: "" }).amount).toBe("Amount is required");
  });

  it.each(["2026-13", "26-12", ""])("refuses a loaded month of %j", (loadedMonth) => {
    expect(fieldsOf(budgetTotalFormSchema, { ...validTotal, loadedMonth }).loadedMonth).toBe(
      "Reload the page and try again"
    );
  });

  it("authors a message for null fields, as formData.get() yields them", () => {
    expect(fieldsOf(budgetTotalFormSchema, { amount: null, loadedMonth: null })).toEqual({
      amount: "Amount is required",
      loadedMonth: "Reload the page and try again",
    });
  });
});

describe("budgetTotalStopSchema", () => {
  it("takes the loaded month only", () => {
    expect(budgetTotalStopSchema.safeParse({ loadedMonth: "2026-12" }).success).toBe(true);
    expect(fieldsOf(budgetTotalStopSchema, { loadedMonth: null })).toEqual({
      loadedMonth: "Reload the page and try again",
    });
  });
});

describe("BUDGET_PERIODS", () => {
  // schema.ts spells the CHECK's value list out (sql.raw is banned), so this
  // holds the two equal.
  it("matches budget_caps_period_check in drizzle/schema.ts", () => {
    const schema = readFileSync(resolve(__dirname, "../../../drizzle/schema.ts"), "utf8");
    const match = /budget_caps_period_check", sql`period = ANY \(ARRAY\[([^\]]+)\]\)/.exec(schema);
    expect(match).not.toBeNull();
    const values = [...match![1].matchAll(/'([a-z]+)'::text/g)].map((m) => m[1]);
    expect(values).toEqual([...BUDGET_PERIODS]);
  });
});
