import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every daily balance is read from v_account_balances_daily or v_net_worth_daily,
 * which decide which accounts count (ADR 0012). A query that reads the table, or
 * adds a rule of its own, can disagree with the other pages (Issue #711), so this
 * reads the source and fails on one. It matches text, so it can't see a rule
 * built from pieces, or a closed date filtered with Drizzle's operators, which is
 * how the account pickers list open accounts.
 */

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Writes the table, so it reads it too, and decides which accounts to write. */
const WRITER = "lib/queries/rebuild-balance.ts";
/** Two of its reads add up transactions, not balances, on liability accounts. */
const LIABILITIES = "lib/queries/liabilities-drilldown.ts";

const RULES = {
  table:
    /\b(?:FROM|JOIN)\s+(?:LATERAL\s+)?(?:public\.)?"?account_balance_history\b|\b(?:from|\w*join)\(\s*accountBalanceHistory\b/gi,
  closedDate:
    /\bclosed_date\b"?\s*(?:[=<>]|!=|IS\b|(?:NOT\s+)?(?:IN|BETWEEN)\b)|[=<>]\s*(?:\w+\.)?"?closed_date\b/gi,
  category: /\baccount_type_category_id\b"?\s*(?:(?:NOT\s+)?IN\s*\(|!=|<>|=\s*(?:\d|\$\{))/gi,
};

/** The source without its comments, which may name the table. Lines keep their numbers. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(/(^|\s)(?:\/\/|--\s).*$/gm, "$1");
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
        "lib/actions/account.ts",
      ])
    );
    expect(queries).toEqual(expect.arrayContaining([WRITER, LIABILITIES, "lib/queries/dashboard.ts"]));
  });

  it("nothing but the rebuild reads account_balance_history", () => {
    expect(found(RULES.table, except(everywhere, WRITER))).toEqual([]);
  });

  it("no query decides by closed date which accounts count", () => {
    expect(found(RULES.closedDate, except(queries, WRITER))).toEqual([]);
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
    ["closedDate", "WHERE a.closed_date IS NULL"],
    ["closedDate", "a.closed_date > ${asOf}::date"],
    ["closedDate", "AND CURRENT_DATE < a.closed_date"],
    ["category", "atc.account_type_category_id IN (${LIABILITY_IDS})"],
    ["category", "atc.account_type_category_id NOT IN (5, 6)"],
    ["category", "atc.account_type_category_id != 2"],
    ["category", "atc.account_type_category_id <> 2"],
    ["category", "at.account_type_category_id = 2"],
    ["category", "at.account_type_category_id = ${id}"],
  ] as const)("%s catches %s", (rule, source) => {
    expect(matches(RULES[rule], source)).toHaveLength(1);
  });

  it.each([
    ["table", "FROM v_account_balances_daily b"],
    ["table", "tx.delete(accountBalanceHistory)"],
    ["table", "// read FROM account_balance_history"],
    ["table", "/**\n * JOIN account_balance_history\n */"],
    ["table", "SELECT 1 -- FROM account_balance_history"],
    ["closedDate", "a.closed_date,"],
    ["closedDate", "a.closed_date::text AS account_closed_date"],
    ["closedDate", ".where(isNull(accounts.closedDate))"],
    ["category", "ON atc.account_type_category_id = at.account_type_category_id"],
    ["category", "GROUP BY b.account_type_category_id, b.account_type_category"],
  ] as const)("%s leaves %s alone", (rule, source) => {
    expect(matches(RULES[rule], source)).toEqual([]);
  });

  it("gives the line a match is on, past a comment", () => {
    expect(matches(RULES.table, "/*\n * one\n */\nsql`\n  FROM account_balance_history`")).toEqual([5]);
  });
});
