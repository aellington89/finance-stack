import { describe, it, expect } from "vitest";
import { liabilityTermsFormSchema } from "@/lib/validations/liability-terms";

// Issue #597. Figures are made up.

const APR_MESSAGE = "APR must be between 0 and 100, with at most 3 decimal places";
const LIMIT_MESSAGE = "Credit limit must be a positive dollar amount (e.g. 5000 or 7500.50)";
const DATE_MESSAGE = "Effective from must be a valid date in YYYY-MM-DD format";

const validForm = { effectiveOn: "2020-03-17", apr: "19.99", creditLimit: "4000" };

const fieldsOf = (input: Record<string, unknown>) => {
  const result = liabilityTermsFormSchema.safeParse(input);
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((i) => [String(i.path[0]), i.message]));
};

describe("liabilityTermsFormSchema", () => {
  it("accepts an APR and a credit limit, as strings for numeric columns", () => {
    expect(liabilityTermsFormSchema.parse(validForm)).toEqual(validForm);
  });

  it.each(["0", "100", "19.999", "100.000"])("accepts an APR of %s", (apr) => {
    expect(liabilityTermsFormSchema.safeParse({ ...validForm, apr }).success).toBe(true);
  });

  it.each(["-1", "100.001", "101", "19.9999", "abc", "1e2"])(
    "rejects an APR of %s with an authored message",
    (apr) => {
      expect(fieldsOf({ ...validForm, apr }).apr).toBe(APR_MESSAGE);
    }
  );

  it.each(["4000", "7500.50", "0.01", "9999999999999.99"])("accepts a credit limit of %s", (creditLimit) => {
    expect(liabilityTermsFormSchema.safeParse({ ...validForm, creditLimit }).success).toBe(true);
  });

  it.each(["0", "0.00", "-1", "1.005", "10000000000000", "abc"])(
    "rejects a credit limit of %s with an authored message",
    (creditLimit) => {
      expect(fieldsOf({ ...validForm, creditLimit }).creditLimit).toBe(LIMIT_MESSAGE);
    }
  );

  it("reads an empty or absent value as not set", () => {
    expect(liabilityTermsFormSchema.parse({ ...validForm, apr: "" })).toEqual({ ...validForm, apr: null });
    expect(liabilityTermsFormSchema.parse({ effectiveOn: "2020-03-17", apr: "19.99" })).toEqual({
      effectiveOn: "2020-03-17",
      apr: "19.99",
      creditLimit: null,
    });
  });

  it("accepts both values empty: whether that clears or is refused is the action's call", () => {
    expect(liabilityTermsFormSchema.parse({ effectiveOn: "2020-03-17", apr: "", creditLimit: "" })).toEqual({
      effectiveOn: "2020-03-17",
      apr: null,
      creditLimit: null,
    });
  });

  it.each(["2020-02-30", "2020-3-17", "03/17/2020"])("rejects an effective date of %s", (effectiveOn) => {
    expect(fieldsOf({ ...validForm, effectiveOn }).effectiveOn).toBe(DATE_MESSAGE);
  });

  it("authors a message for a missing or empty date, rather than Zod's own", () => {
    expect(fieldsOf({})).toEqual({ effectiveOn: "Effective from is required" });
    expect(fieldsOf({ ...validForm, effectiveOn: "" })).toEqual({ effectiveOn: "Effective from is required" });
  });
});
