import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every daily balance is read from v_account_balances_daily or v_net_worth_daily,
 * which decide which accounts count (ADR 0012). A query that reads the table, or
 * adds a rule of its own, can disagree with the other pages (Issue #711), so this
 * reads the source and fails on one. It matches text, so it can't see a rule
 * built from pieces, in a CASE or inside a function call, rows filtered after
 * they're read, or an account's dates filtered with Drizzle's operators, which is
 * how the account pickers list open accounts.
 */

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Writes the table, so it reads it too, and decides which accounts to write. */
const WRITER = "lib/queries/rebuild-balance.ts";
/** Two of its reads add up transactions, not balances, on liability accounts. */
const LIABILITIES = "lib/queries/liabilities-drilldown.ts";

/** Deletes an account's rows with the account: its import, the delete and its filter. */
const ACCOUNT_ACTIONS = "lib/actions/account.ts";

/**
 * The category id as a Drizzle column: `filters.accountTypeCategoryId` is a value.
 * A join through a table that isn't listed fails the test, so list it here.
 */
const CATEGORY_COLUMN = String.raw`\b(?:accountTypes|accountTypeCategories|vAccountBalances(?:Daily|Current))\.accountTypeCategoryId\b`;
const DRIZZLE_OPERATOR = String.raw`\b(?:eq|ne|gte?|lte?|inArray|notInArray|between|notBetween)`;

const RULES = {
  /** Any use of the table, so that no way of writing a read gets past. */
  table: /\baccount_balance_history\b|\baccountBalanceHistory\b/g,
  /** A read of it, for the one file that may name it to delete from it. */
  tableRead: /\b(?:FROM|JOIN)\s+"?account_balance_history\b|\b(?:from|\w*join)\(\s*accountBalanceHistory\b/gi,
  /** An account's dates in SQL, but for a column that's selected or read from a row. */
  accountDates: new RegExp(
    [
      /(?<!\brow\.)\b(?:opened|closed)_date\b(?!"?(?:\s*,|:\s|::text\s+AS\b|\s+(?:AS|FROM)\b))/,
      // Selected columns can be followed by a comma, and so can these.
      /[(=<>]\s*(?:\w+\.)?"?(?:opened|closed)_date\b/,
    ]
      .map((part) => part.source)
      .join("|"),
    "gi"
  ),
  /** The category id beside a value, on either side. The joins compare it with a column, by `=`. */
  category: new RegExp(
    [
      String.raw`(?:\baccount_type_category_id\b"?|\$\{\s*\w+\.accountTypeCategoryId\s*\})(?:::\w+)?\s*(?:[<>]|!=|(?:NOT\s+)?(?:IN|BETWEEN)\b|IS\b|=\s*[(']*(?:\d|\$\{(?!\s*${CATEGORY_COLUMN})|ANY\b))`,
      String.raw`(?:\d|(?<!${CATEGORY_COLUMN}\s*)\})[)']*(?:::\w+)?\s*(?:[<>]=?|<>|!=|=)\s*(?:(?:\w+\.)?"?account_type_category_id\b|\$\{\s*\w+\.accountTypeCategoryId\b)`,
      // The same with Drizzle's operators.
      String.raw`${DRIZZLE_OPERATOR}\(\s*\w+\.accountTypeCategoryId\s*,(?!\s*${CATEGORY_COLUMN})`,
      String.raw`${DRIZZLE_OPERATOR}\((?!\s*${CATEGORY_COLUMN})[^,]+,\s*\w+\.accountTypeCategoryId\b`,
    ].join("|"),
    "gi"
  ),
};

/**
 * The source without its comments, which may name the table. Lines keep their
 * numbers. One pass, or a line comment with a glob in it (`next/*`) opens a block
 * that hides the code after it.
 */
function withoutComments(source: string): string {
  return source.replace(
    /(?<=^|[\s{(,;[])\/\*[\s\S]*?\*\/|(?<=^|\s)(?:\/\/|--\s).*$/gm,
    (comment) => comment.replace(/[^\n]/g, " ")
  );
}

/** Where `rule` matches, as line numbers. */
function matches(rule: RegExp, source: string): number[] {
  const code = withoutComments(source);
  return [...code.matchAll(rule)].map((m) => code.slice(0, m.index).split("\n").length);
}

function sourceFiles(...folders: string[]): string[] {
  return folders.flatMap((folder) =>
    readdirSync(join(APP, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => relative(APP, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  );
}

/** Each match in `files`, as "path:line", so a failure says where to look. */
const found = (rule: RegExp, files: string[]) =>
  files.flatMap((file) =>
    matches(rule, readFileSync(join(APP, file), "utf8")).map((line) => `${file}:${line}`)
  );

const except = (files: string[], ...exempt: string[]) =>
  files.filter((file) => !exempt.includes(file));

describe("daily balances are read through the views", () => {
  const everywhere = sourceFiles("lib", "app", "components");
  const queries = sourceFiles("lib/queries");

  it("reads the files it's meant to", () => {
    expect(everywhere).toEqual(
      expect.arrayContaining([
        "app/(app)/dashboard/page.tsx",
        "components/accounts/accounts-table.tsx",
        ACCOUNT_ACTIONS,
      ])
    );
    expect(queries).toEqual(expect.arrayContaining([WRITER, LIABILITIES, "lib/queries/dashboard.ts"]));
  });

  it("nothing reads account_balance_history but the rebuild", () => {
    expect(found(RULES.table, except(everywhere, WRITER, ACCOUNT_ACTIONS))).toEqual([]);
    expect(found(RULES.table, [ACCOUNT_ACTIONS])).toHaveLength(3);
    expect(found(RULES.tableRead, [ACCOUNT_ACTIONS])).toEqual([]);
  });

  it("no query decides by an account's dates whether it counts", () => {
    expect(found(RULES.accountDates, except(queries, WRITER))).toEqual([]);
  });

  it("no query picks accounts by category id, but for two that add up transactions", () => {
    expect(found(RULES.category, except(queries, LIABILITIES))).toEqual([]);
    expect(found(RULES.category, [LIABILITIES])).toHaveLength(2);
  });
});

// The rules above pass when they match nothing, so these check that they still
// match what the queries said before the views.
describe("the rules", () => {
  it.each([
    ["table", "FROM account_balance_history abh"],
    ["table", "JOIN account_balance_history abh ON abh.account_id = a.account_id"],
    ["table", "FROM\n      account_balance_history"],
    ["table", "db.select().from(accountBalanceHistory)"],
    ["table", ".leftJoin(accountBalanceHistory, eq(a, b))"],
    ["table", "FROM accounts a, account_balance_history h"],
    ["table", "sql`SELECT 1 FROM ${accountBalanceHistory}`"],
    ["table", "db.query.accountBalanceHistory.findMany()"],
    ["table", "// Free of `next/*`.\nFROM account_balance_history\n/** Next. */"],
    ["tableRead", "FROM account_balance_history abh"],
    ["tableRead", "JOIN account_balance_history abh ON abh.account_id = a.account_id"],
    ["tableRead", 'FROM "account_balance_history" abh'],
    ["tableRead", "db.select().from(accountBalanceHistory)"],
    ["tableRead", ".leftJoin(accountBalanceHistory, eq(a, b))"],
    ["tableRead", ".leftJoin(\n  accountBalanceHistory,\n  eq(a, b)\n)"],
    ["accountDates", "WHERE a.closed_date IS NULL"],
    ["accountDates", "a.closed_date > ${asOf}::date"],
    ["accountDates", "AND CURRENT_DATE < a.closed_date"],
    ["accountDates", "a.closed_date::date > CURRENT_DATE"],
    ["accountDates", "COALESCE(a.closed_date, 'infinity') > CURRENT_DATE"],
    ["accountDates", "AND a.opened_date <= b.balance_date"],
    ["accountDates", "GREATEST(a.opened_date, b.balance_date)"],
    ["accountDates", "CURRENT_DATE = a.closed_date AS closes_today"],
    ["accountDates", "CURRENT_DATE < a.closed_date AS is_open"],
    ["accountDates", "CURRENT_DATE > a.closed_date AS is_closed"],
    ["accountDates", 'CURRENT_DATE > a."closed_date" AS is_closed'],
    ["category", "atc.account_type_category_id IN (${LIABILITY_IDS})"],
    ["category", "atc.account_type_category_id NOT IN (5, 6)"],
    ["category", "atc.account_type_category_id != 2"],
    ["category", "atc.account_type_category_id <> 2"],
    ["category", "at.account_type_category_id = 2"],
    ["category", "at.account_type_category_id = ${id}"],
    ["category", "at.account_type_category_id = ANY(${ids})"],
    ["category", "at.account_type_category_id::int = 2"],
    ["category", "at.account_type_category_id = '2'"],
    ["category", "at.account_type_category_id = (${id})"],
    ["category", "at.account_type_category_id < 5"],
    ["category", "at.account_type_category_id > 4"],
    ["category", "b.account_type_category_id BETWEEN 1 AND 4"],
    ["category", "atc.account_type_category_id IS DISTINCT FROM 2"],
    ["category", "2 = at.account_type_category_id"],
    ["category", "2 != at.account_type_category_id"],
    ["category", 'b."account_type_category_id" = 2'],
    ["category", '2 = b."account_type_category_id"'],
    ["category", "4 < at.account_type_category_id"],
    ["category", "5 > at.account_type_category_id"],
    ["category", "5 <= at.account_type_category_id"],
    ["category", "4 >= at.account_type_category_id"],
    ["category", "2 <> at.account_type_category_id"],
    ["category", "${id} = at.account_type_category_id"],
    ["category", "${id}::int = at.account_type_category_id"],
    ["category", "'2' = at.account_type_category_id"],
    ["category", "(${id}) = at.account_type_category_id"],
    ["category", "sql`${accountTypes.accountTypeCategoryId} IN (5, 6)`"],
    ["category", "sql`${accountTypes.accountTypeCategoryId} = ${id}`"],
    ["category", "sql`2 = ${accountTypes.accountTypeCategoryId}`"],
    ["category", "sql`${ accountTypes.accountTypeCategoryId } IN (5, 6)`"],
    ["category", "sql`2 = ${ accountTypes.accountTypeCategoryId }`"],
    ["category", "sql`${id} = ${accountTypes.accountTypeCategoryId}`"],
    ["category", "inArray(vAccountBalancesDaily.accountTypeCategoryId, [5, 6])"],
    ["category", "notInArray(vAccountBalancesDaily.accountTypeCategoryId, LIABILITY_IDS)"],
    ["category", "eq(\n  accountTypes.accountTypeCategoryId,\n  id\n)"],
    ["category", "eq(accountTypes.accountTypeCategoryId, filters.accountTypeCategoryId)"],
    ["category", "eq(filters.accountTypeCategoryId, accountTypes.accountTypeCategoryId)"],
    ["category", "eq(2, accountTypes.accountTypeCategoryId)"],
    ["category", "eq(Number(id), accountTypes.accountTypeCategoryId)"],
    ["category", "ne(accountTypes.accountTypeCategoryId, 2)"],
    ["category", "ne(accountTypes.accountTypeCategoryId , 2)"],
    ["category", "gt(accountTypes.accountTypeCategoryId, 4)"],
    ["category", "gte(accountTypes.accountTypeCategoryId, 5)"],
    ["category", "lt(accountTypes.accountTypeCategoryId, 5)"],
    ["category", "lte(accountTypes.accountTypeCategoryId, 4)"],
    ["category", "between(accountTypes.accountTypeCategoryId, 1, 4)"],
    ["category", "notBetween(accountTypes.accountTypeCategoryId, 5, 6)"],
  ] as const)("%s catches %s", (rule, source) => {
    expect(matches(RULES[rule], source)).toHaveLength(1);
  });

  it.each([
    ["table", "FROM v_account_balances_daily b"],
    ["table", "// read FROM account_balance_history"],
    ["table", "/**\n * JOIN account_balance_history\n */"],
    ["table", "SELECT 1 -- FROM account_balance_history"],
    ["tableRead", "tx.delete(accountBalanceHistory)"],
    ["accountDates", "a.closed_date,"],
    ["accountDates", "closed_date: string | null;"],
    ["accountDates", "closedDate: row.closed_date,"],
    ["accountDates", "a.closed_date::text AS account_closed_date"],
    ["accountDates", "SELECT a.closed_date AS closed"],
    ["accountDates", "SELECT a.closed_date FROM accounts a"],
    ["accountDates", 'SELECT a."closed_date" AS closed'],
    ["accountDates", "SELECT a.closed_date\n  , a.account_name"],
    ["accountDates", "{ closedDate: row.closed_date }"],
    ["accountDates", ".where(isNull(accounts.closedDate))"],
    ["category", "ON atc.account_type_category_id = at.account_type_category_id"],
    ["category", "GROUP BY b.account_type_category_id, b.account_type_category"],
    ["category", "eq(accountTypes.accountTypeCategoryId, accountTypeCategories.accountTypeCategoryId)"],
    ["category", "eq(\n  accountTypes.accountTypeCategoryId,\n  accountTypeCategories.accountTypeCategoryId\n)"],
    ["category", "eq(accountTypeCategories.accountTypeCategoryId, vAccountBalancesDaily.accountTypeCategoryId)"],
    ["category", "eq(accountTypeCategories.accountTypeCategoryId, vAccountBalancesCurrent.accountTypeCategoryId)"],
    ["category", "sql`${accountTypes.accountTypeCategoryId} = ${accountTypeCategories.accountTypeCategoryId}`"],
    ["category", "sql`${ accountTypes.accountTypeCategoryId } = ${ accountTypeCategories.accountTypeCategoryId }`"],
    ["category", "sql`${accountTypes.accountTypeCategoryId} = atc.account_type_category_id`"],
    ["category", "sql`at.account_type_category_id = ${accountTypeCategories.accountTypeCategoryId}`"],
  ] as const)("%s leaves %s alone", (rule, source) => {
    expect(matches(RULES[rule], source)).toEqual([]);
  });

  it("gives the line a match is on, past a comment", () => {
    expect(matches(RULES.table, "/*\n * one\n */\nsql`\n  FROM account_balance_history`")).toEqual([5]);
  });
});
