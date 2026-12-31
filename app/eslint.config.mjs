import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Test output
    "coverage/**",
    // Playwright's report and its traces/screenshots (Issue #141).
    "playwright-report/**",
    "test-results/**",
  ]),
  // Issue #129. Application code logs through lib/log.ts, which emits one line
  // of JSON per record; a bare console.* is unparseable by anything downstream
  // and carries no route/action/user context. This rule is what keeps that
  // true — it is the standing enforcement of the issue's third acceptance
  // criterion, not a style preference.
  //
  // scripts/, tests/ and e2e/ are deliberately out of scope: console output
  // *is* the interface of a CLI like check-changelog.ts or create-user.ts, and
  // of a Playwright global setup. Note this is scoping by inclusion — the four
  // globs below name the application tree, so a new directory outside it is
  // exempt by construction rather than by an ignore entry.
  {
    files: ["app/**/*.{ts,tsx}", "lib/**/*.ts", "components/**/*.{ts,tsx}", "hooks/**/*.ts"],
    rules: { "no-console": "error" },
  },
  // Issue #179. sql.raw() splices its argument into the SQL text with no
  // escaping, so it is the one drizzle API that can carry a value into a query
  // as syntax rather than as a parameter. The audit found exactly that: a URL
  // search param reaching sql.raw() in lib/queries/accounting.ts, held back
  // only by a regex.
  //
  // Every previous use has an escaped or bound equivalent — bind the value,
  // sql.identifier() for an identifier, valueList() for an IN (…) list, or a
  // static sql`` fragment — so the rule is absolute rather than a default with
  // opt-outs. Reaching for an eslint-disable here means the fragment being
  // built is the wrong shape; see docs/input-validation.md.
  //
  // tests/, scripts/ and e2e/ are out of scope, as with no-console above.
  {
    files: ["app/**/*.{ts,tsx}", "lib/**/*.ts", "components/**/*.{ts,tsx}", "hooks/**/*.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "sql",
          property: "raw",
          message:
            "sql.raw() bypasses parameterization (Issue #179). Bind the value with ${…}, use sql.identifier() for an identifier, valueList() for an IN (…) list, or build a static sql`` fragment.",
        },
      ],
    },
  },
  // Issue #712. lib/metrics/ holds the financial formulas, and never reads the
  // database (ADR 0012): a query passes in what it read. That lets the unit
  // tests reach every formula, and keeps the database client out of modules the
  // browser loads. So a file there takes values only from the folder itself and
  // from packages other than drizzle-orm, pg, and pg's own (pg-pool).
  //
  // The pattern's first half refuses any path that climbs out of the folder,
  // such as "./../db" or "@/lib/metrics/../db". Types are allowed from anywhere,
  // since they're gone once compiled, and the tree builders return types the
  // query files declare. The rule doesn't see a dynamic import(). A formula that
  // needs another module with no database import adds it to the pattern.
  {
    files: ["lib/metrics/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "(^|/)\\.\\.(/|$)|^(@/(?!lib/metrics/)|drizzle-orm|pg($|[/-]))",
              allowTypeImports: true,
              message:
                "lib/metrics/ never reads the database (Issue #712). Take the value as an argument, or use `import type` for a type.",
            },
          ],
        },
      ],
    },
  },
  // Issue #148. alert(), confirm() and prompt() hand the page to the browser's
  // own modal, which blocks the thread and ignores the app's theme and focus
  // handling. Confirmations here are Dialogs: the delete dialogs, and
  // components/transactions/transaction-discard-dialog.tsx, which replaced the
  // one call this rule found when it went in. That makes it the standing
  // enforcement of the issue's first acceptance criterion.
  //
  // tests/, scripts/ and e2e/ are out of scope, as with no-console above.
  {
    files: ["app/**/*.{ts,tsx}", "lib/**/*.ts", "components/**/*.{ts,tsx}", "hooks/**/*.ts"],
    rules: { "no-alert": "error" },
  },
]);

export default eslintConfig;
