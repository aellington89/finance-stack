import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import type { Mock } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, auditLog } from "@/drizzle/schema";
import { auth } from "@/auth";
import { createAccount } from "@/lib/actions/account";
import { deleteTestAccountsNamed } from "../account-cleanup";

// vitest-setup.ts mocks @/auth with an authenticated session by default;
// the unauthenticated case below overrides it for a single call.
const mockedAuth = auth as unknown as Mock;

// New for each test, so an account a failed cleanup left can't be counted by the next.
const NAME_PREFIX = "Auth Gate Test";
let accountName: string;
const emptyState = { success: false, errors: {}, message: "" };

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) {
    fd.append(key, val);
  }
  return fd;
}

// A killed run skips afterEach and leaves its account.
beforeAll(() => deleteTestAccountsNamed(NAME_PREFIX));

beforeEach(() => {
  accountName = `${NAME_PREFIX} ${randomUUID()}`;
});

afterEach(async () => {
  await deleteTestAccountsNamed(accountName);
  await db
    .delete(auditLog)
    .where(
      and(
        eq(auditLog.tableName, "accounts"),
        sql`coalesce(${auditLog.afterData}, ${auditLog.beforeData}) ->> 'account_name' = ${accountName}`
      )
    );
});

describe("server action auth gating (createAccount)", () => {
  it("rejects an unauthenticated call and writes no row", async () => {
    mockedAuth.mockResolvedValueOnce(null);

    const result = await createAccount(
      emptyState,
      makeFormData({ accountName, accountTypeId: "1" })
    );

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/signed in/i);

    const rows = await db
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.accountName, accountName));
    expect(rows).toHaveLength(0);

    // The guard rejects before any DB work, so there is nothing for the audit
    // trigger to fire on either (Issue #180).
    const audits = await db
      .select({ auditId: auditLog.auditId })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.tableName, "accounts"),
          sql`${auditLog.afterData} ->> 'account_name' = ${accountName}`
        )
      );
    expect(audits).toHaveLength(0);
  });

  it("accepts an authenticated call and writes the row", async () => {
    const result = await createAccount(
      emptyState,
      makeFormData({ accountName, accountTypeId: "1" })
    );

    expect(result.success).toBe(true);

    const rows = await db
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.accountName, accountName));
    expect(rows).toHaveLength(1);
  });
});
