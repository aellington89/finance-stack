import { describe, it, expect } from "vitest";
import { accountFormSchema } from "@/lib/validations/account";

describe("accountFormSchema", () => {
  it("accepts minimal valid input (name + typeId)", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Checking",
      accountTypeId: "3",
    });
    expect(result.success).toBe(true);
  });

  it("accepts full valid input", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Savings Account",
      accountTypeId: "2",
      accountIdentifier: "****1234",
      openedDate: "2020-01-15",
      closedDate: "2024-06-01",
      initialBalance: "1500.00",
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty account name", () => {
    const result = accountFormSchema.safeParse({
      accountName: "",
      accountTypeId: "1",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((i) => String(i.path[0]));
      expect(fields).toContain("accountName");
    }
  });

  it("rejects account name over 255 characters", () => {
    const result = accountFormSchema.safeParse({
      accountName: "a".repeat(256),
      accountTypeId: "1",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((i) => String(i.path[0]));
      expect(fields).toContain("accountName");
    }
  });

  it("rejects non-integer accountTypeId", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "abc",
    });
    expect(result.success).toBe(false);
  });

  it("rejects zero accountTypeId", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "0",
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative accountTypeId", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "-1",
    });
    expect(result.success).toBe(false);
  });

  it("rejects malformed date", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "1",
      openedDate: "01/15/2020",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((i) => String(i.path[0]));
      expect(fields).toContain("openedDate");
    }
  });

  it("rejects malformed amount", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "1",
      initialBalance: "1,500.00",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((i) => String(i.path[0]));
      expect(fields).toContain("initialBalance");
    }
  });

  it("accepts negative initial balance", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Credit Card",
      accountTypeId: "5",
      initialBalance: "-250.00",
    });
    expect(result.success).toBe(true);
  });

  it("treats missing optional fields as undefined (not errors)", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "1",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.accountIdentifier).toBeUndefined();
      expect(result.data.openedDate).toBeUndefined();
    }
  });

  it("accepts each valid liquidity class", () => {
    for (const klass of [
      "liquid",
      "semi_liquid",
      "illiquid",
      "restricted",
    ] as const) {
      const result = accountFormSchema.safeParse({
        accountName: "Test",
        accountTypeId: "1",
        liquidityClass: klass,
      });
      expect(result.success).toBe(true);
    }
  });

  it("accepts null liquidityClass (inherit from type)", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "1",
      liquidityClass: null,
    });
    expect(result.success).toBe(true);
  });

  it("accepts missing liquidityClass (undefined)", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "1",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.liquidityClass).toBeUndefined();
    }
  });

  it("rejects arbitrary liquidityClass strings", () => {
    const result = accountFormSchema.safeParse({
      accountName: "Test",
      accountTypeId: "1",
      liquidityClass: "very_liquid",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((i) => String(i.path[0]));
      expect(fields).toContain("liquidityClass");
    }
  });
});

// Issue #600: a loan's fixed terms. Every figure and date is made up.
describe("accountFormSchema: loan terms", () => {
  const PRINCIPAL = "Original principal must be a positive dollar amount (e.g. 25000 or 7500.50)";
  const MATURITY_FORMAT = "Maturity date must be a valid date in YYYY-MM-DD format";
  const MATURITY_ORDER = "Maturity date must be after the opened date";

  /** Every issue the form gets back, as `field: message`, or [] when it's accepted. */
  const issuesOf = (fields: Record<string, unknown>) =>
    accountFormSchema
      .safeParse({ accountName: "Loan", accountTypeId: "1", ...fields })
      .error?.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) ?? [];

  it.each(["0.01", "25000", "7500.50", "7500.5", "9999999999999.99"])("accepts a principal of %s", (originalPrincipal) => {
    expect(issuesOf({ originalPrincipal })).toEqual([]);
  });

  it.each(["0", "0.00", "-25000", "7500.505", "10000000000000", "245,000", "10k", " ", null])(
    "refuses a principal of %j",
    (originalPrincipal) => {
      expect(new Set(issuesOf({ originalPrincipal }))).toEqual(new Set([`originalPrincipal: ${PRINCIPAL}`]));
    }
  );

  it.each([
    ["the day before", "2020-03-14", [`maturityDate: ${MATURITY_ORDER}`]],
    ["the same day", "2020-03-15", [`maturityDate: ${MATURITY_ORDER}`]],
    ["the day after", "2020-03-16", []],
  ])("compares the maturity date with the opened date: %s", (_name, maturityDate, issues) => {
    expect(issuesOf({ openedDate: "2020-03-15", maturityDate })).toEqual(issues);
  });

  it("accepts either date alone", () => {
    expect(issuesOf({ maturityDate: "2020-03-14" })).toEqual([]);
    expect(issuesOf({ openedDate: "2020-03-15" })).toEqual([]);
  });

  // Each is also before the opened date, which adds no second message.
  it.each(["2019-02-30", "2019-3-1", "03/14/2019", null])("refuses a maturity date of %j once", (maturityDate) => {
    expect(issuesOf({ openedDate: "2020-03-15", maturityDate })).toEqual([`maturityDate: ${MATURITY_FORMAT}`]);
  });

  // A bad opened date isn't compared with the maturity date, so it adds no message there.
  it.each(["2020-02-30", "9999", "abc"])("refuses an opened date of %j, and a closed one, once each", (date) => {
    expect(issuesOf({ openedDate: date, closedDate: date, maturityDate: "2030-01-01" })).toEqual([
      "openedDate: Date must be in YYYY-MM-DD format",
      "closedDate: Date must be in YYYY-MM-DD format",
    ]);
  });

  it("reports the order beside another field's error", () => {
    expect(issuesOf({ accountName: "", openedDate: "2020-03-15", maturityDate: "2020-03-15" })).toEqual([
      "accountName: Account name is required",
      `maturityDate: ${MATURITY_ORDER}`,
    ]);
  });
});
