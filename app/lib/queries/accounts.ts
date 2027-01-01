import { db } from "@/lib/db";
import { eq, or, sql } from "drizzle-orm";
import {
  accounts,
  accountTypes,
  accountTypeCategories,
  transactions,
} from "@/drizzle/schema";

export interface AccountBalanceRow {
  /**
   * The section the row belongs in, from the view's flags. Both are false for a
   * category the user added, which counts toward neither total.
   */
  isAsset: boolean;
  isLiability: boolean;
  accountTypeCategory: string | null;
  accountType: string | null;
  accountName: string | null;
  balance: number;
}

/**
 * Today's balance of each account that counts today, with subtotals. The view
 * decides which do (ADR 0012), so an account is listed until its closed date.
 */
export async function getAccountBalances(): Promise<AccountBalanceRow[]> {
  // GROUP BY ROLLUP produces subtotal rows (account_type_category + account_type
  // subtotals) and, within each pair of flags, a total row for the section. Those
  // rows have NULL in the grouped columns, which the caller uses to distinguish
  // summary rows from leaf rows.
  const result = await db.execute(sql`
    SELECT
      b.is_asset,
      b.is_liability,
      b.account_type_category,
      b.account_type,
      b.account_name,
      SUM(b.balance) AS balance
    FROM v_account_balances_daily b
    WHERE b.balance_date = CURRENT_DATE
    GROUP BY
      b.is_asset, b.is_liability,
      ROLLUP(b.account_type_category, b.account_type, b.account_name)
    ORDER BY
      b.account_type_category NULLS LAST,
      b.account_type NULLS LAST,
      b.account_name NULLS LAST
  `);

  return (
    result.rows as {
      is_asset: boolean;
      is_liability: boolean;
      account_type_category: string | null;
      account_type: string | null;
      account_name: string | null;
      balance: string;
    }[]
  ).map((row) => ({
    isAsset: row.is_asset,
    isLiability: row.is_liability,
    accountTypeCategory: row.account_type_category,
    accountType: row.account_type,
    accountName: row.account_name,
    balance: parseFloat(row.balance) || 0,
  }));
}

export interface AccountTypeOption {
  id: number;
  name: string;
  /** The category's id, which says whether the type is a liability (isLiabilityCategory()). */
  categoryId: number;
  liquidityClass: string | null;
}

export async function getAccountTypes(): Promise<AccountTypeOption[]> {
  const rows = await db
    .select({
      id: accountTypes.accountTypeId,
      type: accountTypes.accountType,
      category: accountTypeCategories.accountTypeCategory,
      categoryId: accountTypes.accountTypeCategoryId,
      liquidityClass: accountTypes.liquidityClass,
    })
    .from(accountTypes)
    .innerJoin(
      accountTypeCategories,
      eq(
        accountTypes.accountTypeCategoryId,
        accountTypeCategories.accountTypeCategoryId
      )
    )
    .orderBy(
      accountTypeCategories.accountTypeCategory,
      accountTypes.accountType
    );

  return rows.map((r) => ({
    id: r.id,
    name: `${r.type} (${r.category})`,
    categoryId: r.categoryId,
    liquidityClass: r.liquidityClass,
  }));
}

export interface AccountRow {
  accountId: number;
  accountName: string;
  accountTypeId: number;
  accountType: string;
  accountTypeCategory: string;
  /** The category's id, which is what code tests (e.g. "is this a liability"). */
  accountTypeCategoryId: number;
  accountIdentifier: string | null;
  openedDate: string | null;
  closedDate: string | null;
  liquidityClass: string | null;
  /** A loan's fixed terms (Issue #600), which only a liability has. */
  originalPrincipal: string | null;
  maturityDate: string | null;
}

export async function getAccountById(
  accountId: number
): Promise<AccountRow | null> {
  const rows = await db
    .select({
      accountId: accounts.accountId,
      accountName: accounts.accountName,
      accountTypeId: accounts.accountTypeId,
      accountType: accountTypes.accountType,
      accountTypeCategory: accountTypeCategories.accountTypeCategory,
      accountTypeCategoryId: accountTypeCategories.accountTypeCategoryId,
      accountIdentifier: accounts.accountIdentifier,
      openedDate: accounts.openedDate,
      closedDate: accounts.closedDate,
      liquidityClass: accounts.liquidityClass,
      originalPrincipal: accounts.originalPrincipal,
      maturityDate: accounts.maturityDate,
    })
    .from(accounts)
    .innerJoin(accountTypes, eq(accounts.accountTypeId, accountTypes.accountTypeId))
    .innerJoin(
      accountTypeCategories,
      eq(
        accountTypes.accountTypeCategoryId,
        accountTypeCategories.accountTypeCategoryId
      )
    )
    .where(eq(accounts.accountId, accountId))
    .limit(1);

  return rows[0] ?? null;
}

export interface AccountListRow {
  accountId: number;
  accountName: string;
  accountTypeId: number;
  accountType: string;
  accountTypeCategory: string;
  accountIdentifier: string | null;
  openedDate: string | null;
  closedDate: string | null;
  balance: number;
}

export async function getAccountsList(): Promise<AccountListRow[]> {
  const result = await db.execute(sql`
    SELECT
      a.account_id,
      a.account_name,
      at.account_type_id,
      at.account_type,
      atc.account_type_category,
      a.account_identifier,
      a.opened_date,
      a.closed_date,
      COALESCE(v.current_balance, 0) AS balance
    FROM accounts a
    JOIN account_types at USING (account_type_id)
    JOIN account_type_categories atc USING (account_type_category_id)
    LEFT JOIN v_account_balances_current v USING (account_id)
    ORDER BY atc.account_type_category, at.account_type, a.account_name
  `);

  return (
    result.rows as {
      account_id: number;
      account_name: string;
      account_type_id: number;
      account_type: string;
      account_type_category: string;
      account_identifier: string | null;
      opened_date: string | null;
      closed_date: string | null;
      balance: string;
    }[]
  ).map((row) => ({
    accountId: row.account_id,
    accountName: row.account_name,
    accountTypeId: row.account_type_id,
    accountType: row.account_type,
    accountTypeCategory: row.account_type_category,
    accountIdentifier: row.account_identifier,
    openedDate: row.opened_date,
    closedDate: row.closed_date,
    balance: parseFloat(row.balance) || 0,
  }));
}

export async function accountHasTransactions(
  accountId: number
): Promise<boolean> {
  const result = await db
    .select({ id: transactions.transactionId })
    .from(transactions)
    .where(
      or(
        eq(transactions.accountId, accountId),
        eq(transactions.relatedAccountId, accountId)
      )
    )
    .limit(1);

  return result.length > 0;
}
