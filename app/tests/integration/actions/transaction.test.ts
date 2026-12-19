import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { accounts, transactions, accountBalanceHistory } from "@/drizzle/schema";
import { eq, inArray } from "drizzle-orm";
import {
  submitTransaction,
  updateTransaction,
  duplicateTransaction,
  deleteTransaction,
} from "@/lib/actions/transaction";
import { rebuildAccountBalance } from "@/lib/queries/rebuild-balance";

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) {
    fd.append(key, val);
  }
  return fd;
}

const emptyState = { success: false, errors: {}, message: "" };

let testAccountId: number;
let secondaryAccountId: number;
let extraAccountIds: number[];

async function createAccount(name: string): Promise<number> {
  const [inserted] = await db
    .insert(accounts)
    .values({ accountName: name, accountTypeId: 1 })
    .returning({ accountId: accounts.accountId });
  extraAccountIds.push(inserted.accountId);
  return inserted.accountId;
}

beforeEach(async () => {
  extraAccountIds = [];
  testAccountId = await createAccount("Txn Test Account");
  secondaryAccountId = await createAccount("Txn Test Account (secondary)");
});

afterEach(async () => {
  if (extraAccountIds.length === 0) return;
  await db
    .delete(transactions)
    .where(inArray(transactions.accountId, extraAccountIds));
  await db
    .delete(accountBalanceHistory)
    .where(inArray(accountBalanceHistory.accountId, extraAccountIds));
  await db
    .delete(accounts)
    .where(inArray(accounts.accountId, extraAccountIds));
});

// ─── submitTransaction ────────────────────────────────────────────────────────

describe("submitTransaction", () => {
  it("inserts a transaction and returns success", async () => {
    const fd = makeFormData({
      transactionDescription: "Grocery Store",
      transactionDate: "2024-03-15",
      amount: "-82.50",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await submitTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    const rows = await db
      .select({ transactionId: transactions.transactionId })
      .from(transactions)
      .where(eq(transactions.accountId, testAccountId));
    expect(rows.length).toBe(1);
  });

  it("builds balance history after insert", async () => {
    const fd = makeFormData({
      transactionDescription: "Paycheck",
      transactionDate: "2024-03-15",
      amount: "3000.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    await submitTransaction(emptyState, fd);

    const history = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(history.length).toBeGreaterThan(0);
  });

  it("returns validation errors for empty description", async () => {
    const fd = makeFormData({
      transactionDescription: "",
      transactionDate: "2024-03-15",
      amount: "50.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await submitTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("transactionDescription");
  });

  it("returns validation errors for invalid date", async () => {
    const fd = makeFormData({
      transactionDescription: "Test",
      transactionDate: "not-a-date",
      amount: "50.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await submitTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("transactionDate");
  });

  it("returns validation errors for invalid amount", async () => {
    const fd = makeFormData({
      transactionDescription: "Test",
      transactionDate: "2024-03-15",
      amount: "abc",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await submitTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("amount");
  });
});

// ─── updateTransaction ────────────────────────────────────────────────────────

async function seedTransaction(overrides: {
  accountId: number;
  amount?: string;
  date?: string;
  description?: string;
  relatedAccountId?: number | null;
}): Promise<number> {
  const [inserted] = await db
    .insert(transactions)
    .values({
      transactionDescription: overrides.description ?? "Seed",
      transactionDate: overrides.date ?? "2024-03-15",
      accountId: overrides.accountId,
      amount: overrides.amount ?? "100.00",
      relatedAccountId: overrides.relatedAccountId ?? null,
      transactionTypeId: 1,
      transactionCategoryId: 1,
    })
    .returning({ transactionId: transactions.transactionId });
  return inserted.transactionId;
}

describe("updateTransaction", () => {
  it("updates description, date, and amount", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "100.00",
      description: "Old description",
      date: "2024-03-15",
    });

    const fd = makeFormData({
      transactionId: String(transactionId),
      transactionDescription: "New description",
      transactionDate: "2024-04-01",
      amount: "250.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    const [row] = await db
      .select()
      .from(transactions)
      .where(eq(transactions.transactionId, transactionId));
    expect(row.transactionDescription).toBe("New description");
    expect(row.transactionDate).toBe("2024-04-01");
    expect(row.amount).toBe("250.00");
  });

  it("rebuilds balance history for both old and new accounts when accountId changes", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "500.00",
      date: "2024-03-15",
    });

    const fd = makeFormData({
      transactionId: String(transactionId),
      transactionDescription: "Moved",
      transactionDate: "2024-03-15",
      amount: "500.00",
      accountId: String(secondaryAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    // Old account's balance history should now reflect zero transactions.
    const oldHistory = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    for (const row of oldHistory) {
      expect(Number(row.cumulativeBalance)).toBe(0);
    }

    // New account should have a balance row reflecting the moved transaction.
    const newHistory = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, secondaryAccountId));
    expect(newHistory.length).toBeGreaterThan(0);
    expect(
      newHistory.some((row) => Number(row.cumulativeBalance) === 500)
    ).toBe(true);
  });

  it("rebuilds balance history for both primary and related account on transfer edit", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "100.00",
      relatedAccountId: secondaryAccountId,
    });

    const thirdAccountId = await createAccount("Txn Test Account (third)");

    const fd = makeFormData({
      transactionId: String(transactionId),
      transactionDescription: "Transfer reroute",
      transactionDate: "2024-03-15",
      amount: "100.00",
      accountId: String(testAccountId),
      relatedAccountId: String(thirdAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    const [row] = await db
      .select({ relatedAccountId: transactions.relatedAccountId })
      .from(transactions)
      .where(eq(transactions.transactionId, transactionId));
    expect(row.relatedAccountId).toBe(thirdAccountId);

    // Primary account's balance history should still exist.
    const primaryHistory = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(primaryHistory.length).toBeGreaterThan(0);
  });

  // Issue #394: the rebuild replaces the account's history, so the days before
  // the new date don't keep the moved transaction's old running balance.
  it("leaves no history before the new date when an account's only transaction moves later", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "300.00",
      date: "2024-03-15",
    });
    const fields = {
      transactionDescription: "Seed",
      amount: "300.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    };

    // Build history from the original date first, through a real save.
    const first = await updateTransaction(
      emptyState,
      makeFormData({ ...fields, transactionId: String(transactionId), transactionDate: "2024-03-15" })
    );
    expect(first.success).toBe(true);
    const built = await db
      .select({ balanceDate: accountBalanceHistory.balanceDate })
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(built.some((row) => row.balanceDate === "2024-03-15")).toBe(true);

    const moved = await updateTransaction(
      emptyState,
      makeFormData({ ...fields, transactionId: String(transactionId), transactionDate: "2024-03-20" })
    );
    expect(moved.success).toBe(true);

    const history = await db
      .select({ balanceDate: accountBalanceHistory.balanceDate })
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(history.length).toBeGreaterThan(0);
    expect(history.filter((row) => row.balanceDate < "2024-03-20")).toEqual([]);
  });

  it("returns validation errors when amount is invalid", async () => {
    const transactionId = await seedTransaction({ accountId: testAccountId });

    const fd = makeFormData({
      transactionId: String(transactionId),
      transactionDescription: "Test",
      transactionDate: "2024-03-15",
      amount: "abc",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("amount");

    // Original row unchanged.
    const [row] = await db
      .select({ description: transactions.transactionDescription })
      .from(transactions)
      .where(eq(transactions.transactionId, transactionId));
    expect(row.description).toBe("Seed");
  });

  it("returns 'Transaction not found' for a non-existent ID", async () => {
    const fd = makeFormData({
      transactionId: "999999999",
      transactionDescription: "Nope",
      transactionDate: "2024-03-15",
      amount: "1.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.message).toBe("Transaction not found");
  });

  it("rejects non-positive transactionId without touching the DB", async () => {
    const fd = makeFormData({
      transactionId: "0",
      transactionDescription: "Test",
      transactionDate: "2024-03-15",
      amount: "1.00",
      accountId: String(testAccountId),
      transactionTypeId: "1",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.message).toBe("Invalid transaction ID");
  });

  it("rolls back the UPDATE when an FK constraint fails", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      description: "Original",
    });

    const fd = makeFormData({
      transactionId: String(transactionId),
      transactionDescription: "Should not persist",
      transactionDate: "2024-03-15",
      amount: "1.00",
      accountId: String(testAccountId),
      transactionTypeId: "999999",
      transactionCategoryId: "1",
    });

    const result = await updateTransaction(emptyState, fd);
    expect(result.success).toBe(false);

    const [row] = await db
      .select({ description: transactions.transactionDescription })
      .from(transactions)
      .where(eq(transactions.transactionId, transactionId));
    expect(row.description).toBe("Original");
  });
});

// ─── deleteTransaction ────────────────────────────────────────────────────────

describe("deleteTransaction", () => {
  it("deletes the row and rebuilds balance history for the affected account", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "100.00",
    });
    const otherTxnId = await seedTransaction({
      accountId: testAccountId,
      amount: "200.00",
      date: "2024-03-20",
    });

    const fd = makeFormData({ transactionId: String(transactionId) });
    const result = await deleteTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    const remaining = await db
      .select({ id: transactions.transactionId })
      .from(transactions)
      .where(eq(transactions.accountId, testAccountId));
    expect(remaining.map((r) => r.id)).toEqual([otherTxnId]);

    // Balance history should reflect just the surviving transaction (200.00).
    const history = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(history.length).toBeGreaterThan(0);
    expect(
      history.some((row) => Number(row.cumulativeBalance) === 200)
    ).toBe(true);
  });

  it("clears all balance history when deleting the last transaction on an account", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "100.00",
    });

    // seedTransaction writes no history, so build it first: otherwise the
    // empty result below holds whether or not the delete clears anything.
    await db.transaction((tx) => rebuildAccountBalance(tx, testAccountId));
    const before = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(before.length).toBeGreaterThan(0);

    const fd = makeFormData({ transactionId: String(transactionId) });
    const result = await deleteTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    const after = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, testAccountId));
    expect(after).toEqual([]);
  });

  it("rebuilds balance history for both accounts on a transfer delete", async () => {
    const transactionId = await seedTransaction({
      accountId: testAccountId,
      amount: "100.00",
      relatedAccountId: secondaryAccountId,
    });
    // Add a non-transfer transaction on secondary to keep it non-empty.
    await seedTransaction({
      accountId: secondaryAccountId,
      amount: "50.00",
      date: "2024-04-01",
    });

    const fd = makeFormData({ transactionId: String(transactionId) });
    const result = await deleteTransaction(emptyState, fd);
    expect(result.success).toBe(true);

    // Secondary should still have its own balance history.
    const secondaryHistory = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, secondaryAccountId));
    expect(secondaryHistory.length).toBeGreaterThan(0);
  });

  it("returns 'Transaction not found' for a non-existent ID", async () => {
    const fd = makeFormData({ transactionId: "999999999" });
    const result = await deleteTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.message).toBe("Transaction not found");
  });

  it("rejects non-positive transactionId without touching the DB", async () => {
    const fd = makeFormData({ transactionId: "-1" });
    const result = await deleteTransaction(emptyState, fd);
    expect(result.success).toBe(false);
    expect(result.message).toBe("Invalid transaction ID");
  });

  // Issue #179. These two clear `Number.isInteger` or `> 0` but not both an
  // integer check and the int4 ceiling, so before parseEntityId() they bound
  // into the query and raised 22P02 / 22003 in the driver.
  it.each(["1.5", "2147483648"])(
    "rejects %s as a transactionId without touching the DB",
    async (badId) => {
      const result = await deleteTransaction(
        emptyState,
        makeFormData({ transactionId: badId })
      );
      expect(result.success).toBe(false);
      expect(result.message).toBe("Invalid transaction ID");
    }
  );
});

// ─── duplicateTransaction (issue #241) ───────────────────────────────────────

/** The copies duplicateTransaction has made of one source row. */
function copiesOf(sourceId: number) {
  return db
    .select()
    .from(transactions)
    .where(eq(transactions.duplicatedFromTransactionId, sourceId));
}

describe("duplicateTransaction", () => {
  it("inserts a new row with the edited fields, linked to an untouched source", async () => {
    const sourceId = await seedTransaction({
      accountId: testAccountId,
      amount: "-1500.00",
      date: "2024-03-01",
      description: "Rent",
    });
    const [sourceBefore] = await db
      .select()
      .from(transactions)
      .where(eq(transactions.transactionId, sourceId));

    const result = await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: String(sourceId),
        transactionDescription: "Rent",
        transactionDate: "2024-04-01",
        amount: "-1550.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result).toEqual({
      success: true,
      errors: {},
      message: "Transaction duplicated successfully",
    });

    const copies = await copiesOf(sourceId);
    expect(copies).toHaveLength(1);
    const [copy] = copies;
    expect(copy.transactionId).not.toBe(sourceId);
    expect(copy).toMatchObject({
      transactionDescription: "Rent",
      transactionDate: "2024-04-01",
      amount: "-1550.00",
      accountId: testAccountId,
      relatedAccountId: null,
      duplicatedFromTransactionId: sourceId,
    });

    // The source is read, never written.
    const [sourceAfter] = await db
      .select()
      .from(transactions)
      .where(eq(transactions.transactionId, sourceId));
    expect(sourceAfter).toEqual(sourceBefore);
  });

  it("rebuilds balance history for the accounts the copy was moved to", async () => {
    const sourceId = await seedTransaction({
      accountId: testAccountId,
      amount: "500.00",
    });
    const thirdAccountId = await createAccount("Txn Test Account (third)");
    // rebuildAccountBalance() builds an account's series from its *own* rows
    // (account_id), so a related account with none has nothing to rebuild.
    // seedTransaction() skips the rebuild, so history appearing here is the
    // duplicate's doing — the same trick as the transfer-delete test above.
    await seedTransaction({
      accountId: thirdAccountId,
      amount: "50.00",
      date: "2024-04-01",
    });

    const result = await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: String(sourceId),
        transactionDescription: "Seed",
        transactionDate: "2024-03-15",
        amount: "500.00",
        accountId: String(secondaryAccountId),
        relatedAccountId: String(thirdAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result.success).toBe(true);

    const secondaryHistory = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, secondaryAccountId));
    expect(
      secondaryHistory.some((row) => Number(row.cumulativeBalance) === 500)
    ).toBe(true);

    const thirdHistory = await db
      .select()
      .from(accountBalanceHistory)
      .where(eq(accountBalanceHistory.accountId, thirdAccountId));
    expect(thirdHistory.length).toBeGreaterThan(0);
  });

  it("refuses a source that does not exist, and inserts nothing", async () => {
    const result = await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: "999999999",
        transactionDescription: "Nope",
        transactionDate: "2024-03-15",
        amount: "1.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "The transaction being duplicated no longer exists"
    );

    const rows = await db
      .select({ id: transactions.transactionId })
      .from(transactions)
      .where(eq(transactions.accountId, testAccountId));
    expect(rows).toEqual([]);
  });

  it("returns field errors and inserts nothing when the amount is invalid", async () => {
    const sourceId = await seedTransaction({ accountId: testAccountId });

    const result = await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: String(sourceId),
        transactionDescription: "Seed",
        transactionDate: "2024-03-15",
        amount: "abc",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result.success).toBe(false);
    expect(result.errors).toHaveProperty("amount");
    expect(await copiesOf(sourceId)).toEqual([]);
  });

  it("rejects a non-positive sourceTransactionId without touching the DB", async () => {
    const result = await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: "0",
        transactionDescription: "Test",
        transactionDate: "2024-03-15",
        amount: "1.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result.success).toBe(false);
    expect(result.message).toBe("Invalid transaction ID");
  });

  it("keeps the link when the copy is edited afterwards", async () => {
    const sourceId = await seedTransaction({ accountId: testAccountId });
    await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: String(sourceId),
        transactionDescription: "Seed",
        transactionDate: "2024-03-15",
        amount: "100.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    const [copy] = await copiesOf(sourceId);

    const edited = await updateTransaction(
      emptyState,
      makeFormData({
        transactionId: String(copy.transactionId),
        transactionDescription: "Seed, edited",
        transactionDate: "2024-03-16",
        amount: "120.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(edited.success).toBe(true);

    const [after] = await db
      .select()
      .from(transactions)
      .where(eq(transactions.transactionId, copy.transactionId));
    expect(after.transactionDescription).toBe("Seed, edited");
    expect(after.duplicatedFromTransactionId).toBe(sourceId);
  });

  // The column has no FK by design (migration 0008): provenance outlives the
  // row it names, and deleting a copied transaction must not be blocked.
  it("leaves the copy and its link in place when the source is deleted", async () => {
    const sourceId = await seedTransaction({ accountId: testAccountId });
    await duplicateTransaction(
      emptyState,
      makeFormData({
        sourceTransactionId: String(sourceId),
        transactionDescription: "Seed",
        transactionDate: "2024-03-15",
        amount: "100.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );

    const deleted = await deleteTransaction(
      emptyState,
      makeFormData({ transactionId: String(sourceId) })
    );
    expect(deleted.success).toBe(true);

    const copies = await copiesOf(sourceId);
    expect(copies).toHaveLength(1);
    expect(copies[0].duplicatedFromTransactionId).toBe(sourceId);
  });

  it("is the only writer of the link: submitTransaction leaves it null", async () => {
    const result = await submitTransaction(
      emptyState,
      makeFormData({
        transactionDescription: "Fresh entry",
        transactionDate: "2024-03-15",
        amount: "10.00",
        accountId: String(testAccountId),
        transactionTypeId: "1",
        transactionCategoryId: "1",
      })
    );
    expect(result.success).toBe(true);

    const [row] = await db
      .select({ link: transactions.duplicatedFromTransactionId })
      .from(transactions)
      .where(eq(transactions.accountId, testAccountId));
    expect(row.link).toBeNull();
  });
});

// ─── non-blank CHECK constraint (issue #147) ─────────────────────────────────

describe("transactions_transaction_description_not_blank", () => {
  it("rejects a direct insert with an empty description (Postgres check violation 23514)", async () => {
    await expect(
      db.insert(transactions).values({
        transactionDescription: "",
        transactionDate: "2024-03-15",
        accountId: testAccountId,
        amount: "1.00",
        transactionTypeId: 1,
        transactionCategoryId: 1,
      })
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });
});
