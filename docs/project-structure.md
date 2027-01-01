# Project structure

Repository layout and directory tree.

## Directory tree

```
finance-stack/
├── docker-compose.yml                    # Infrastructure definition (development — builds from source)
├── Makefile                              # Short names for the everyday commands (#133; README.md, "Make targets")
├── .env.example                          # Template for credentials (copy to .env)
├── .dockerignore                         # Excludes files from Docker build context
├── .gitattributes                        # Keeps LF line endings in shell scripts and the Makefile, on Windows too (#133)
├── .githooks/pre-commit                  # Refuses a commit that stages a secret, a lint error or a type error (#133; CONTRIBUTING.md, "Pre-commit hook")
├── deploy/                               # Deployment bundle — packed as finance-stack-X.Y.Z.tar.gz per release by scripts/pack-bundle.sh (#227, #347)
│   ├── deploy.sh                         # Install + upgrade: installs the release's bundle, backup gate, health gate, automatic rollback (#228, #347)
│   ├── compose.yml                       # Production stack: images pinned to ${APP_VERSION}, no build:, finance-app on 127.0.0.1; line 1 is the bundle stamp
│   ├── .env.example                      # Deploy-time env — the root template plus APP_VERSION and IMAGE_REGISTRY
│   ├── finance-stack.service             # systemd unit (oneshot around `docker compose up -d`)
│   └── README.md                         # Install + upgrade runbook; ships with the release it describes
├── app/                                  # Next.js 16 application (App Router)
│   ├── Dockerfile                        # Multi-stage Docker build (deps → build → runner)
│   ├── .dockerignore                     # Excludes node_modules, .next, etc. from build context
│   ├── .gitignore                        # Excludes node_modules, .next, .env*, coverage
│   ├── README.md                         # App-specific development notes and scripts reference
│   ├── package.json                      # Node.js dependencies and scripts
│   ├── tsconfig.json                     # TypeScript compiler config
│   ├── next.config.ts                    # Next.js config — standalone output for Docker, security headers + CSP (#182)
│   ├── auth.ts                           # Auth.js (NextAuth v5) config — Credentials provider, JWT sessions (#120)
│   ├── proxy.ts                          # Next 16 proxy (renamed middleware) — redirects unauthenticated requests to /login
│   ├── instrumentation.ts                # onRequestError — captures unhandled server throws as structured logs (#129); register() starts the recurring scheduler (#135)
│   ├── drizzle.config.ts                 # Drizzle ORM config (schema path + migrations output dir)
│   ├── eslint.config.mjs                 # ESLint flat-config (Next.js + TypeScript rules, no-console over app code)
│   ├── postcss.config.mjs                # PostCSS config (Tailwind CSS v4 plugin)
│   ├── .env.local.example                # Template for app env vars (copy to .env.local)
│   ├── app/                              # App Router — pages and layouts
│   │   ├── api/health/route.ts           # Liveness probe — one SELECT 1 + BUILD_INFO; target of the Docker healthcheck and release smoke test (public, #191)
│   │   ├── api/health/seed-data/route.ts # Seed-row drift check against SEED_REFERENCES — 503 + drift[] (session-gated, 401 without one; #191)
│   │   ├── api/auth/[...nextauth]/route.ts # Auth.js sign-in/sign-out/session endpoints
│   │   ├── layout.tsx                    # Root layout (fonts, ThemeProvider, Toaster)
│   │   ├── globals.css                   # Global styles and Tailwind CSS theme variables
│   │   ├── global-error.tsx              # Root-layout error boundary — own <html>/<body>, no app providers (#129)
│   │   ├── favicon.ico
│   │   ├── (landing)/                    # Route group — no sidebar
│   │   │   └── page.tsx                  #   Landing page (/)
│   │   ├── (auth)/                       # Route group — no sidebar
│   │   │   └── login/page.tsx            #   Sign-in page (/login)
│   │   └── (app)/                        # Route group — sidebar navigation shell
│   │       ├── layout.tsx                #   App shell (SidebarProvider + AppSidebar + SidebarInset) + auth() gate → /login
│   │       ├── error.tsx                 #   Error boundary — retry UI; reports with route + digest (#129)
│   │       ├── dashboard/                #   Tabbed dashboard — 5 sections, each with drill-down sub-tabs:
│   │       │   ├── layout.tsx            #     Layout: top-level section tabs + ensureTodayBalances()
│   │       │   ├── dashboard-tabs.tsx    #     Top-level tabs (Summary / Personal Accounting / Transactions / Accounts / Work Expenses)
│   │       │   ├── page.tsx              #     Summary overview (/dashboard) — page-level date filter, date-aware KPI snapshot + trends
│   │       │   ├── net-worth/            #     Summary › Net Worth drill-down (allocation, drivers, decomposition, waterfall)
│   │       │   ├── assets/               #     Summary › Assets drill-down (allocation, performance, liquidity, trend)
│   │       │   ├── liabilities/          #     Summary › Liabilities drill-down (debt cost, credit utilization, allocation, debt-mix, waterfall, debt service, performance)
│   │       │   ├── accounting/           #     Personal Accounting:
│   │       │   │   ├── page.tsx              #       Overview — charts + Income/Expenses/Investments KPI columns
│   │       │   │   ├── income/page.tsx       #       Income drill-down (stub)
│   │       │   │   ├── expenses/page.tsx     #       Expenses drill-down (stub)
│   │       │   │   ├── investments/page.tsx  #       Investments drill-down (stub)
│   │       │   │   ├── cash-flow/page.tsx    #       Cash Flow drill-down (stub)
│   │       │   │   └── budget/page.tsx       #       Budget — spending against each cap and the monthly total for a month (?month=), one budget's spending month by month (?category=, ?dateFrom=, ?dateTo=), the monthly total (set, edit, stop), and the budgets in force (add, edit, stop) (#542, #543, #544, #554, #555, #560)
│   │       │   ├── transactions/         #     Transactions:
│   │       │   │   ├── page.tsx              #       Overview — filter bar + list + new-transaction form
│   │       │   │   ├── categories/page.tsx   #       Categories drill-down (stub)
│   │       │   │   ├── merchants/page.tsx    #       Merchants drill-down (stub)
│   │       │   │   └── recurring/page.tsx    #       Recurring — recurring-transaction templates: list + add/edit/delete (#135)
│   │       │   ├── accounts/             #     Accounts:
│   │       │   │   ├── page.tsx              #       Overview — visual balance sheet
│   │       │   │   ├── activity/page.tsx     #       Activity drill-down (stub)
│   │       │   │   └── reconciliation/page.tsx #     Reconciliation drill-down (stub)
│   │       │   └── work-expenses/        #     Work Expenses:
│   │       │       ├── page.tsx              #       Overview — KPIs + charts
│   │       │       └── reimbursements/page.tsx #     Reimbursements drill-down (stub)
│   │       ├── accounts/                 #   /accounts, /accounts/new, /accounts/[id]/edit
│   │       ├── settings/categories/      #   /settings/categories — transaction categories and account types
│   │       ├── settings/admin/           #   /settings/admin — transaction types and account type categories, admins only (notFound() otherwise; #87)
│   │       ├── settings/about/           #   /settings/about — "What's New": the running version and CHANGELOG.md (lib/changelog.ts)
│   │       └── test-ui/                  #   /test-ui — UI component verification page
│   ├── components.json                   # shadcn/ui configuration
│   ├── drizzle/                          # Drizzle ORM schema + migrations
│   │   ├── schema.ts                     # Source of truth for schema — edit, then run db:generate
│   │   ├── relations.ts                  # Table relations for type-safe joins
│   │   └── migrations/                   # Authored migrations (versioned, applied by drizzle-kit migrate)
│   │       ├── 0000_baseline.sql         # Baseline matching current prod schema
│   │       ├── 0001_add_indexes_related_account_and_abh.sql # Indexes on balance history and transactions' related account (#127)
│   │       ├── 0002_tighten_non_empty_description_name.sql # No empty account names or transaction descriptions (#147)
│   │       ├── 0003_add_users_table.sql  # users table for authentication (#120)
│   │       ├── 0004_add_audit_log.sql    # audit_log + the audit_row_change() trigger, hand-appended (#180)
│   │       ├── 0005_add_transaction_category_reporting_role.sql # transaction_categories.reporting_role, backfilled (#111)
│   │       ├── 0006_add_users_role_check.sql # users.role is admin or user (#87)
│   │       ├── 0007_add_import_log.sql   # import_log, one row per file the importer attempts (#124)
│   │       ├── 0008_add_transaction_duplicated_from.sql # transactions.duplicated_from_transaction_id, no FK on purpose (#241)
│   │       ├── 0009_latest_balance_view_lateral.sql # v_account_balances_current reads each latest balance by a LATERAL probe (#126)
│   │       ├── 0010_add_balance_transfers.sql # balance_transfers + its audit trigger, hand-appended (#417)
│   │       ├── 0011_add_recurring_transactions.sql # recurring_transactions + the transactions link pair and its UNIQUE; audit trigger hand-appended (#135)
│   │       ├── 0012_add_budget_caps.sql      # budget_caps, dated changes to each category's cap; audit trigger hand-appended (#542)
│   │       ├── 0013_add_budget_totals.sql    # budget_totals, dated changes to the monthly total; audit trigger hand-appended (#554)
│   │       ├── 0014_add_rebuild_account_balance.sql # rebuild_account_balance(), the definer function every balance rebuild runs, and rebuild_all_account_balances(), the full rebuild only POSTGRES_USER can run; hand-written, no table changes (#394)
│   │       ├── 0015_add_account_terms.sql    # account_terms, dated changes to a liability's APR and credit limit; audit trigger hand-appended (#597)
│   │       ├── 0016_add_daily_balance_views.sql # v_account_balances_daily and v_net_worth_daily, which accounts count on which day and their totals (#711)
│   │       ├── 0017_add_loan_terms.sql       # accounts.original_principal and maturity_date, a loan's fixed terms (#600)
│   │       └── meta/                     # Drizzle migration journal and snapshots
│   │           ├── _journal.json         # Ordered list of applied migrations (idx, tag, breakpoints)
│   │           └── 0000_snapshot.json    # Full schema snapshot at the 0000_baseline migration
│   ├── scripts/
│   │   ├── migrate-and-seed.sh           # Entrypoint for the `migrate` Compose service (drizzle-kit migrate + seed)
│   │   ├── preflight-superuser.sh        # Runs first in that job: names a POSTGRES_PASSWORD/volume mismatch (#189)
│   │   ├── check-audit.ts                 # CI gate: npm audit at HIGH/CRITICAL with the allowlist in .audit-allowlist; logic in audit-allowlist-core.ts (#352)
│   │   ├── check-changelog.ts             # CI gate: version, newest section, marker and tag agree; logic in check-changelog-core.ts
│   │   ├── check-docs.ts                  # CI gate: the two guide indexes (docs-index-check.ts), then the docs lint (docs-lint-run.ts)
│   │   ├── docs-lint.mjs                  # The lint itself, a verbatim copy of dev_process's lib/docs-lint.mjs (docs/PROCESS.md, "Upgrades")
│   │   ├── check-seed-references.ts       # CI gate: SEED_REFERENCES (id, name) must match shared-lookups.sql (#155), which must stay additive (#187)
│   │   ├── create-user.ts                 # First-user CLI / password reset (npm run auth:create-user -- <username>)
│   │   ├── reset-test-db.mjs              # `make db-reset`: rebuilds Finances_Test, once it has checked the URL, the login and the server (#133)
│   │   └── seed-reference-check.ts        # Pure parse + diff helpers backing the gate (unit-tested)
│   ├── hooks/
│   │   ├── use-mobile.ts                 # Mobile breakpoint detection hook (used by sidebar)
│   │   └── use-text-input.ts             # State for a server-rendered text field, keeping text typed before hydration (#614)
│   ├── components/
│   │   ├── app-sidebar.tsx               # Global sidebar navigation (Dashboard, Accounts, Settings, Admin for an admin, About) + sign-out
│   │   ├── version-badge.tsx             # The running version, at the bottom of the sidebar
│   │   ├── auth/login-form.tsx           # Sign-in form (useActionState → authenticate action)
│   │   ├── ui/                           # shadcn/ui primitives + custom wrappers
│   │   │   ├── combobox.tsx              # Searchable select dropdown (custom)
│   │   │   ├── currency-input.tsx        # Dollar amount field: rewrites what it can read with two decimals, leaves the rest as typed (custom, #624)
│   │   │   ├── date-picker.tsx           # Single-date calendar popover (custom)
│   │   │   ├── date-range-picker.tsx     # Date range with quick-select presets + manual input (custom)
│   │   │   ├── date-range-macros.ts      # Saved Quick Select macros: types, built-in defaults, localStorage helpers
│   │   │   ├── input-group.tsx           # Input with inline prefix/suffix slot (custom)
│   │   │   └── sidebar-state.ts          # sidebar_state cookie: name, max-age, parser; read by the (app) layout (#118)
│   │   ├── charts/                       # Chart components (client components)
│   │   │   ├── accounting-chart.tsx      # Time-series area chart for income/expenses/investments (Recharts)
│   │   │   ├── expenses-category-chart.tsx # Donut chart for expense category breakdown (Recharts)
│   │   │   ├── work-expenses-chart.tsx   # Grouped bar chart for work expenses vs reimbursements over time
│   │   │   ├── net-worth-chart.tsx       # Reusable time-series line chart (Recharts)
│   │   │   ├── waterfall-chart.tsx       # Net worth waterfall analysis chart (Recharts)
│   │   │   ├── net-worth-timeseries-chart.tsx # Multi-series decomposition chart for net-worth drill-down (Recharts)
│   │   │   ├── asset-allocation-chart.tsx # Treemap of assets by category → account type (Recharts)
│   │   │   ├── assets-timeseries-chart.tsx # Stacked area chart of asset balances by category (Recharts)
│   │   │   ├── liability-allocation-chart.tsx # Treemap of liabilities by category → account type (Recharts)
│   │   │   ├── liabilities-timeseries-chart.tsx # Stacked area chart of liability balances by category (Recharts)
│   │   │   ├── debt-waterfall-chart.tsx  # Debt waterfall (Start → Payments → Interest → Other → End) (Recharts)
│   │   │   ├── accounting-axis.ts        # The accounting chart's axis and tooltip formatters, by time grouping, unit-tested (#296)
│   │   │   ├── timeseries-pivot.ts       # Turns query rows into one object per date for the over-time charts, unit-tested (#296)
│   │   │   ├── waterfall-bars.ts         # The net worth waterfall's bars, unit-tested
│   │   │   ├── debt-waterfall-bars.ts    # The debt waterfall's bars, unit-tested
│   │   │   ├── waterfall-axis.ts         # The y-axis both waterfall charts share (#251)
│   │   │   ├── budget-history-chart.tsx  # One budget's spending against its cap, a bar per month: the cap line, an icon over a month past it, gaps, and a labeled line at a period switch (Recharts, #560)
│   │   │   ├── budget-cap-line.ts        # The month-by-month budget chart's colors, cap line path, and the side a period switch's label goes on; unit-tested (#560)
│   │   │   ├── gauge-badge.tsx           # Custom SVG semicircular gauge with range segments; long titles truncate (#543)
│   │   │   └── range-colors.ts           # The gauges' segment hex colors, shared by the dashboard and the Budget tab, and the budget chart's bar color (#543, #560)
│   │   ├── accounting/                   # Personal Accounting components
│   │   │   ├── budget-progress-card.tsx  # Spending vs. budget: the monthly total's gauge first, then a gauge per budget, most used first, for the current or an earlier month (#543, #544, #555)
│   │   │   ├── budget-month-nav.tsx      # The spending card's ‹ / month / › / This month links, keeping the address's other parameters, even ones still loading, and focus, across a month change (#544, #560)
│   │   │   ├── budget-total-card.tsx     # Current monthly total: total, allocated, available + set/edit/stop dialogs, focus kept on its first button (#554)
│   │   │   ├── budget-total-dialog.tsx   # Set/edit dialog for the monthly total: amount, what budgets add up to, the month it applies from (#554)
│   │   │   ├── stop-budget-total-dialog.tsx # Stop confirmation: budgets can be any amount from this month on (#554)
│   │   │   ├── budgets-card.tsx          # Current budgets: the budgets in force + add/edit/stop dialogs, a yearly row's monthly share while a total is set (#542, #544, #554)
│   │   │   ├── budget-dialog.tsx         # Add/edit dialog: category, period, amount, and the month the change applies from (#542)
│   │   │   ├── stop-budget-dialog.tsx    # Stop confirmation: no budget from this month on, earlier months keep their cap (#542)
│   │   │   ├── budget-chart-view.ts      # The month-by-month chart's logic: readBudgetChart() for what the card shows, a category's months with gaps, period switches, chartSummary() for the line that sums it up, and the words for a month, the bars and the span; unit-tested (#560)
│   │   │   ├── budget-chart-card.tsx     # Month by month: the category and date range, a line that sums the chart up (announced when it changes), and the chart and its table, or why there's no chart (#560)
│   │   │   ├── budget-category-picker.tsx # The month-by-month chart's category, kept in the address beside the other controls' parameters (#560)
│   │   │   ├── budget-chart-table.tsx    # The month-by-month chart's figures as a table for screen readers: budget, spent, cap, and over by (#560)
│   │   │   └── budget-view.ts            # Period labels, monthHasTurned(), sortByUrgency(), budgetHref(), readBudgetFigures(), budgetHistoryBounds() and the gauge's scale; unit-tested (#542, #543, #544, #555, #560)
│   │   ├── accounts/                     # Accounts page components
│   │   │   ├── accounts-table.tsx        # Two-column balance sheet with expand/collapse
│   │   │   ├── accounts-by-category.tsx  # Grouped card view: Assets and Liabilities cards, arranged by the room the page has, with per-type + icon
│   │   │   ├── account-form.tsx          # Create/edit account form with combobox type selector
│   │   │   ├── balance-transfers-card.tsx # Edit page's Balance transfers section on liability accounts: list with what's left on each + add/edit/delete dialogs (#417, #427)
│   │   │   ├── balance-transfer-dialog.tsx # Add/edit dialog: posting + fee pickers, promo end date + APR (#417)
│   │   │   ├── balance-transfer-candidates.ts # What the two pickers offer, and in what order, unit-tested (#417)
│   │   │   ├── rates-and-limits-card.tsx # A liability account's APR and credit limit in force today, and every change to them, with add/edit/delete dialogs, on its edit page (#608)
│   │   │   ├── rates-and-limits-dialog.tsx # Add/edit dialog for one change: effective date, APR, credit limit (#608)
│   │   │   ├── liability-terms-view.ts # The dialog's date rules: lastChangeDate(), the last date a change may take, and changeInForceOn(), the change to prefill a new one from; unit-tested (#608)
│   │   │   └── delete-account-dialog.tsx # Delete confirmation dialog with transaction check
│   │   ├── settings/                     # Settings page components
│   │   │   ├── entity-card.tsx           # Reusable card for flat entities (name-only CRUD)
│   │   │   ├── account-types-card.tsx    # Account Types card with types nested under category
│   │   │   ├── entity-dialog.tsx         # Add/edit modal dialog (name + optional category combobox)
│   │   │   └── delete-entity-dialog.tsx  # Delete confirmation dialog with in-use guard
│   │   ├── dashboard/                    # Dashboard-specific components
│   │   │   ├── page-header.tsx           # Standard page header — optional sub-nav + h1 title + filter bar below (shared by all dashboard pages)
│   │   │   ├── drilldown-tabs.tsx        # Config-driven drill-down sub-tabs for every section (DRILLDOWN_SECTIONS source of truth)
│   │   │   ├── coming-soon.tsx           # Placeholder body for scaffolded drill-down pages not yet built out
│   │   │   ├── accounting-filters.tsx    # Label-less multi-select combobox filter bar for accounting page
│   │   │   ├── accounting-kpi-card.tsx   # KPI card with change indicator for accounting metrics
│   │   │   ├── accounting-change.ts      # The arrow, percent and label for a "to Date" card's change from the previous period; unit-tested (#712)
│   │   │   ├── date-range-filter.tsx     # URL-param-driven date range filter wrapper; its default's label, scrolling, and extra parameters are props (#560)
│   │   │   ├── latest-address.tsx        # LatestAddressProvider + useLatestAddress() — the address last asked for, so a control keeps another's change that's still loading (#560)
│   │   │   ├── date-range-error.tsx       # Inline "Invalid date range" error state (rendered when validateDateRange rejects params)
│   │   │   ├── net-worth-drivers-table.tsx # Expandable net worth drivers table (category → account type → account)
│   │   │   ├── asset-performance-table.tsx # Expandable assets performance table (category → account type → account)
│   │   │   ├── liquidity-breakdown.tsx   # Liquidity classification tiles + stacked bar
│   │   │   ├── liquidity-tiles.ts        # Builds those tiles from the query's result, unit-tested
│   │   │   ├── liability-performance-table.tsx # Expandable liability performance table (category → account type → account), with each account's stated and effective APR (#598)
│   │   │   ├── debt-cost-cards.tsx       # Second Liabilities KPI row: weighted APR with the debt it covers, estimated monthly interest, and credit utilization, colored by its band (#598, #657)
│   │   │   ├── credit-lines-card.tsx     # "Cards and lines": a credit utilization gauge per account with a limit, colored by its band, long-term ones in their own list (#598, #657)
│   │   │   ├── credit-left.tsx           # The credit still available, or how far over the limit; under each gauge and the utilization figure (#598)
│   │   │   ├── debt-mix-breakdown.tsx    # Debt mix tiles per account type; a type with balance left on an active transfer splits into balance transfer / revolving (#417, #427). Also draws the debt by APR band (#598)
│   │   │   ├── debt-mix-tiles.ts         # Builds the debt mix tiles: labels, colors, and order, with a type that has balance left on a transfer as two tiles; unit-tested
│   │   │   ├── apr-bands.ts              # Each APR band's label and color (#598)
│   │   │   ├── utilization-bands.ts      # The credit utilization bands and their colors, for the gauges and the figure (#657)
│   │   │   ├── balance-transfer-tracker.tsx # Liabilities "Balance Transfers" card: payoff tracker, one row per active transfer, with the APR its card's non-promo debt is projected at and the interest added to the pace (#417, #427, #599)
│   │   │   ├── debt-service-summary.tsx  # Period payments, interest accrued, estimated principal paid + per-account sub-table
│   │   │   ├── expand-toggle.tsx         # Disclosure button for an expandable table row: aria-expanded, Tab/Enter/Space (#144)
│   │   │   └── signed-change.tsx         # SignedChange: a gain/loss in green/red with a trend icon, so direction is not color-only; TrendIcon: the icon alone (#144)
│   │   └── transactions/                 # Transaction-specific components
│   │       ├── transaction-form.tsx      # Transaction entry form (client component)
│   │       ├── transaction-list.tsx      # Sortable transaction table with inline edit, duplicate + delete (client component)
│   │       ├── transaction-edit-row.tsx  # Inline row form: edit (updateTransaction) or duplicate as a new row (duplicateTransaction, #241)
│   │       ├── transaction-delete-dialog.tsx # Delete confirmation modal (uses deleteTransaction action)
│   │       ├── transaction-discard-dialog.tsx # Discard-unsaved-changes confirmation when switching inline rows (#148, #241)
│   │       ├── transaction-filters.tsx   # Label-less filter bar with date range, multi-select, amount
│   │       ├── combobox-fields.tsx       # Account/type/category pickers, moved out of the transaction form to be shared (#135)
│   │       ├── recurring-transactions-card.tsx # The Recurring tab: template table + add/edit/delete dialogs (#135)
│   │       ├── recurring-transaction-dialog.tsx # Add/edit dialog: the six fields, "repeats every N", next/end dates, live preview (#135)
│   │       ├── recurring-schedule-view.ts # Pure status + save preview for the Recurring tab, mirroring the save's rules; unit-tested (#135)
│   │       └── transaction-columns.ts    # Shared ColumnKey type + visible-columns cookie helpers (server- and client-safe)
│   ├── lib/                              # Shared libraries
│   │   ├── constants/reference-ids.ts    # Centralized seed-row references (id + canonical name): SEED_REFERENCES drives the /api/health/seed-data drift check, SHIPPED_ROWS drives row protection (#109)
│   │   ├── constants/protected-rows.ts   # protectionFor() — which lookup rows /settings/categories refuses to rename or delete, and why (#109)
│   │   ├── constants/reporting-roles.ts  # What a transaction category means to the debt reports (#111)
│   │   ├── db/index.ts                   # Drizzle ORM client (PostgreSQL connection)
│   │   ├── db/audited.ts                 # auditedTransaction() — names the actor for the audit trigger (#180)
│   │   ├── db/system-transaction.ts      # systemTransaction() — the same for a background job, by label, with bounded lock waits (#135)
│   │   ├── recurring/schedule.ts         # Pure recurring-date math, always from the anchor, UTC integers; unit-tested (#135)
│   │   ├── recurring/materialize.ts      # Creates due occurrences: one template (a save) or every due one (the scheduler) (#135)
│   │   ├── recurring/scheduler.ts        # The in-process hourly timer, started by instrumentation.ts register() (#135)
│   │   ├── log.ts                        # Structured single-line JSON logger — isomorphic, LOG_LEVEL-gated (#129)
│   │   ├── report.ts                     # reportError() — the one error choke point; redacts drizzle params + pg detail (#129)
│   │   ├── error-tracking.ts             # Sends reported errors to GlitchTip when ERROR_DSN is set (#232)
│   │   ├── version.ts                    # The version and build stamp, baked in at build time
│   │   ├── changelog.ts                  # Parses CHANGELOG.md for /settings/about
│   │   ├── auth/roles.ts                 # The user role vocabulary (#87)
│   │   ├── auth/password.ts              # scrypt hashPassword/verifyPassword (node:crypto, no native deps)
│   │   ├── auth/verify-credentials.ts    # Username/password check against the users table
│   │   ├── auth/authorize-credentials.ts # Rate limit + credential check — the authorize() body, kept testable (#182)
│   │   ├── auth/guard.ts                 # requireActionUser() — session gate + per-user mutation rate limit at the top of every server action
│   │   ├── security/csp.ts               # Builds the content security policy and its per-request nonce (#237)
│   │   ├── security/rate-limit.ts        # Zero-dependency in-memory fixed-window counter (#182)
│   │   ├── security/login-limit.ts       # Sign-in rate-limit policy — key derivation and budget (#182)
│   │   ├── actions/utils.ts              # Shared ActionState type and buildFieldErrors() helper
│   │   ├── actions/failure.ts            # actionFailure() — reports a caught action error with its actor, returns the ActionState (#129)
│   │   ├── actions/auth.ts               # Server actions for sign-in (authenticate) and sign-out
│   │   ├── actions/transaction.ts        # Server action for transaction submission
│   │   ├── actions/account.ts            # Server actions for account create, update, delete
│   │   ├── actions/categories.ts         # Server actions for category/type create, update, delete
│   │   ├── actions/balance-transfer.ts   # Server actions for balance transfer create, update, delete (#417)
│   │   ├── actions/recurring-transaction.ts # Server actions for recurring transaction create, update, delete; a save adds what is already due (#135)
│   │   ├── actions/budget.ts             # Server actions for budget and monthly-total create, update, stop; each change starts this month, and budgets must fit the total (#542, #554)
│   │   ├── actions/liability-terms.ts    # Server actions that add, edit and delete a liability's dated APR and credit limit changes, under the account's lock (#597)
│   │   ├── metrics/_percent.ts           # Shared percent math (round2, pct, percentChange) for the formulas and the drilldown queries
│   │   ├── metrics/net-worth-drivers.ts  # Pure builder for the drivers tree (category → type → account), unit-tested
│   │   ├── metrics/asset-performance.ts  # Pure builder for the asset performance tree, unit-tested
│   │   ├── metrics/balance-transfer-payoff.ts # Pure payoff math: the balance split between transfers, months left, pace, required, projection, status, and a projection that charges each of a card's balances its own rate; unit-tested (#417, #427, #599)
│   │   ├── metrics/debt-metrics.ts       # Pure debt cost and utilization math: debt by APR under the promo rule, weighted APR, monthly interest, APR bands, effective APR, credit in use and available; unit-tested (#598)
│   │   ├── metrics/loan-progress.ts      # Pure loan payoff math: the 3-month pace, whether it can be measured yet, the month a loan pays off, and its status against its maturity date; unit-tested (#600)
│   │   ├── metrics/debt-mix.ts           # A type's debt split into balance transfer and revolving, each with its share of all debt; unit-tested (#417, #712)
│   │   ├── metrics/budget-status.ts      # Percent used, left, over, and near the cap, for budgets and credit limits; unit-tested (#543, #712)
│   │   ├── metrics/net-worth-ratios.ts   # Summary's gauges: assets and equity per dollar of debt, and the percent of assets owned; unit-tested (#712)
│   │   ├── metrics/debt-service.ts       # Interest and principal as shares of the payments made; unit-tested (#712)
│   │   ├── metrics/reimbursement.ts      # Work expenses still to be reimbursed, and the percent paid back; unit-tested (#712)
│   │   ├── metrics/category-share.ts     # A category's share of all categories' total; unit-tested (#712)
│   │   ├── queries/_aggregates.ts        # Shared SQL fragments (sum-by-type, the balance on a day from the daily view, a day capped at today, bound IN-list, promo-active interval)
│   │   ├── queries/accounts.ts           # Account balance queries (ROLLUP aggregation)
│   │   ├── queries/accounting.ts         # Accounting queries (time series, period totals, category breakdown, averages)
│   │   ├── queries/work-expenses.ts      # Work expense queries (period totals, time series, category breakdown)
│   │   ├── queries/dashboard.ts          # Dashboard queries (net worth, time series)
│   │   ├── queries/net-worth-drilldown.ts # Net worth drill-down queries (waterfall, drivers, decomposition)
│   │   ├── queries/assets-drilldown.ts   # Assets drill-down queries (allocation, performance, liquidity, decomposition)
│   │   ├── queries/liabilities-drilldown.ts # Liabilities drill-down queries (allocation, performance, decomposition, debt service, waterfall)
│   │   ├── queries/balance-transfers.ts  # Active balance transfers and what's left on each (request-cached); the tracker's rows, with each card's APR and recorded interest; the edit page's list and picker candidates (#417, #427, #599)
│   │   ├── queries/debt-cost.ts          # getDebtPositions(): each liability's balance, APR, credit limit and loan terms on the as-of date, for those that count that day (request-cached); getDebtCost(): what the debt costs, with each account's stated and effective APR; getCreditUtilization(): how much credit is in use (#598, #600)
│   │   ├── queries/liability-categories.ts # The two liability account_type_category ids, current and long-term, and isLiabilityCategory()
│   │   ├── queries/rebuild-balance.ts    # Per-account balance history rebuild
│   │   ├── queries/recurring-transactions.ts # The Recurring tab's template list, and the database's today with when it ends (#135)
│   │   ├── queries/budgets.ts            # capsInForceOn(), the one in-force rule; the Budget tab's list, spending for the current or an earlier month, against each cap and the monthly total, each cap's spending month by month over a span, the earliest changes, and the database's month with when it ends (#542, #543, #544, #555, #560)
│   │   ├── queries/liability-terms.ts    # termsInForceOn(), the in-force rule for a liability's APR and credit limit; getLiabilityTerms(), an account's terms in force and its history (#597, #608)
│   │   ├── queries/loan-progress.ts      # getLoanHistory(): when each loan started owing, when its debt first fell, and its balance 3 months back, from its daily balances (#600)
│   │   ├── queries/transactions.ts       # Transaction queries (filtered, sorted, form options)
│   │   ├── queries/date-range.ts         # Shared dateFrom/dateTo URL-param parsing + 30-day default
│   │   ├── queries/categories.ts         # Queries for all four reference-data tables
│   │   ├── format/financial.ts           # Shared signed-currency, change-color, percent helpers (used by asset + liability tables)
│   │   ├── format/dates.ts               # Reads YYYY-MM-DD values as local dates, and formats them
│   │   ├── forms/amount.ts               # readAmount() — the strict reader of a typed dollar amount (#624)
│   │   ├── forms/transaction.ts          # Post-submit state helper (persists Date, Account, Type across submits)
│   │   ├── validations/account.ts        # Zod schema for account form validation
│   │   ├── validations/transaction.ts    # Zod schema for transaction form validation
│   │   ├── validations/categories.ts     # Zod schemas for category/type forms
│   │   ├── validations/balance-transfer.ts # Zod schema + the pure link checker for balance transfers (#417)
│   │   ├── validations/recurring-transaction.ts # Zod schema + the pure schedule checker for recurring transactions (#135)
│   │   ├── validations/budget.ts         # Zod schemas for the budget actions, and the periods a cap can cover (#542)
│   │   ├── validations/budget-month.ts   # parseBudgetMonth() — the Budget tab's month from the URL — and shiftMonth() (#544)
│   │   ├── validations/budget-chart.ts   # budgetChartSpan() — the months the Budget tab's chart covers, from the URL's date range (#560)
│   │   ├── validations/liability-terms.ts # Zod schema for a liability terms change: effective date, APR, credit limit (#597)
│   │   ├── validations/date-range.ts     # Canonical dateFrom/dateTo validator (format + ordering) + isValidIsoDate
│   │   ├── validations/id.ts             # parseEntityId()/isEntityId() — the one positive-int4 check for every ID (#179)
│   │   ├── validations/search-params.ts  # validateFilterParams() — ID lists, amount, descriptions from the URL (#179)
│   │   └── utils.ts                      # Utility helpers (cn() class merge)
│   ├── tests/                            # Vitest test suite
│   │   ├── unit/                         # Unit tests (no DB required)
│   │   │   ├── validations/              #   Zod schema tests (account, transaction, categories, date-range, id, search-params, recurring-transaction, balance-transfer, budget, budget-month, budget-chart, liability-terms)
│   │   │   ├── actions/                  #   Action utility tests (buildFieldErrors)
│   │   │   ├── components/               #   Component function tests (waterfall transform, liquidity, asset perf, debt-mix, debt cost, credit lines, debt-waterfall, liability perf, date-range macros, recurring schedule view, amount fields, Summary's headline, the category donut's legend)
│   │   │   ├── scripts/                  #   Build-tooling tests (seed-reference gate parse + diff, the pre-commit hook run by real commits, the Makefile and its owner check, what `make db-reset` refuses, the shell scripts' line endings)
│   │   │   ├── next-config-headers.test.ts  #   Security-header + CSP contract — the CI gate for #182
│   │   │   └── lib/                      #   Library utility tests
│   │   │       ├── utils.test.ts         #     cn() class-merge helper
│   │   │       ├── security/             #     Rate limiter (window, eviction) and sign-in key normalization (#182)
│   │   │       ├── forms/                #     Form helpers (transaction post-submit state, amount reader)
│   │   │       ├── format/               #     Formatters (signed-currency, change-color, percent helpers)
│   │   │       ├── db/                   #     auditedTransaction() actor plumbing
│   │   │       ├── recurring/            #     Recurring-date math (anchor clamping, due walks, labels, time-zone independence) and the scheduler's timer (#135)
│   │   │       ├── log.test.ts           #     Structured logger (single-line output, LOG_LEVEL gate, hostile payloads)
│   │   │       ├── report.test.ts        #     reportError() serialization + drizzle/pg redaction
│   │   │       ├── metrics/              #     The financial formulas (percent math, net worth drivers, asset performance, balance transfer payoff, debt cost, loan payoff and status, debt mix split, budget status, net worth ratios, debt service shares, reimbursement, category share) (#712)
│   │   │       └── queries/              #     Query helpers (liability-categories pinned IDs, date-range param parsing), and a check that balances are read only through the views (#711)
│   │   ├── jsdom/                        # The jsdom project's setup file, and helpers that type before hydration (#296, #614, #625)
│   │   ├── support/                      # Helpers shared across test files
│   │   │   ├── run-reset.ts              #   Runs `make db-reset`'s script with stub docker and npm, so no test can reach a real drop (#133)
│   │   │   ├── assert-test-database.ts   #   The "never run this against Finances" guard, for the integration suite and e2e/ (#141)
│   │   │   └── color-contrast.ts         #   Theme tokens read from globals.css and their WCAG contrast ratio, for the unit tests (#362, #657, #560)
│   │   └── integration/                  # Integration tests (requires Finances_Test DB)
│   │       ├── setup.ts                  #   Global setup — asserts test DB URL
│   │       ├── vitest-setup.ts           #   Per-test setup/teardown (mocks @/auth with a signed-in session, resets rate-limit counters)
│   │       ├── actions/                  #   Server action tests (account, transaction, auth gating, rate limiting, audit trail, failure logging, validation contract)
│   │       ├── auth/                     #   Credential verification and sign-in rate limiting against the real users table
│   │       ├── api/                      #   API route tests (health drift check)
│   │       ├── scripts/                  #   What `make db-reset` checks on the server before it drops anything, and what it then runs (#133)
│   │       ├── recurring/                #   The recurring-transaction materializer against Postgres: exactly-once, backfill, ends, closed accounts, date parity, the link pair's constraints (#135)
│   │       └── queries/                  #   Query function tests (accounting, grouping matrix, the account form's reads, rebuild-balance, its lock and its database function, the daily balance views, closed accounts in the totals on Summary, Net Worth, Assets, Liabilities and Dashboard → Accounts, drilldowns, the recurring-transactions list)
│   ├── e2e/                              # Playwright end-to-end suite (#141)
│   │   ├── money-path.spec.ts            #   The main spec: account → transaction → rebuild → dashboard KPI
│   │   ├── csp.spec.ts                   #   The nonce CSP in a real browser: Next's scripts run, nothing reports a violation (#237)
│   │   ├── today-balances.spec.ts        #   A tab click lists an account added since the dashboard loaded (#408, #711)
│   │   ├── sidebar-state.spec.ts         #   A collapsed sidebar survives a reload, in the server HTML (#118)
│   │   ├── chart-tab-order.spec.ts       #   Tab doesn't stop on a chart's internal drawing layers (PR #538)
│   │   ├── row-actions-visibility.spec.ts #  Hover-revealed row buttons also show on focus and on touch screens (#525)
│   │   ├── accounts-layout.spec.ts       #   Every account name on /accounts shows whole, from a phone to 1440px (#528)
│   │   ├── auth.setup.ts                 #   Signs in once, saves the session as storageState
│   │   ├── global-setup.ts               #   Test-DB guard + creates the user the suite signs in as
│   │   ├── global-teardown.ts            #   Deletes every row and the user the run created
│   │   └── fixtures/                     #   Names, amounts and the psql-level helpers the three share
│   ├── playwright.config.ts              # Playwright configuration (builds the app, serves it on :3100, recurring scheduler off)
│   └── vitest.config.ts                  # Vitest configuration (unit, jsdom and integration projects)
├── importer/                              # File import service
│   ├── Dockerfile                         # finance-importer image — bakes poll.py, lookups.py, heartbeat.py + pinned deps, non-root (#224)
│   ├── requirements.txt                   # Pinned Python deps, installed at build time (Dependabot `pip`)
│   ├── requirements-dev.txt               # Test-only deps (pytest) — excluded from the build context
│   ├── poll.py                            # Polling loop and parser dispatcher (committed, baked into the image)
│   ├── lookups.py                         # Name-based PK resolution for parsers — no hardcoded ids (#273)
│   ├── heartbeat.py                       # Liveness heartbeat poll.py touches, and the Compose healthcheck that reads it (#132)
│   ├── tests/                             # pytest suite — dispatch loop, lookup resolution, heartbeat, import_log constraints, balance rebuilds
│   └── parsers/                           # One module per import type (gitignored, bind-mounted)
├── imports/                               # Drop folders — one per import type (gitignored)
├── backups/                               # pg_dump output from the pg-backup service (contents gitignored)
├── docs/                                 # The guides (docs/README.md indexes them), with decisions/ (ADRs) and design/ (design docs)
├── .github/workflows/ci.yml             # CI: schema-drift + seed-reference gates, lint, unit + integration + importer tests, E2E job
├── .github/workflows/release.yml        # CI: tag-triggered stamped build, health + security-header smoke test, GitHub Release
├── .github/workflows/backup-smoke.yml   # CI: weekly backup + restore round-trip smoke test (#122); also the repo's shellcheck step
├── .github/workflows/deploy-smoke.yml   # CI: deploy.sh from a packed bundle — install, refresh, failed upgrade → rollback, refusals (#228, #347)
├── .github/workflows/pr-standards.yml   # CI: PR title and description check, synced from the shared dev process with the issue forms and PR template
├── .github/workflows/secret-scan.yml   # CI: gitleaks over what's pushed, and over the full history weekly (#181)
├── .github/workflows/                  # Also synced from the shared dev process: claude.yml, claude-review.yml, delivery-plan.yml, labels.yml, triage.yml
├── .github/dependabot.yml              # Weekly dependency updates (docs/PROCESS.md, "Upgrades")
├── .dev-process.json                   # Which shared dev process files are synced here, and their version (docs/PROCESS.md)
├── .vscode/extensions.json              # Recommended VS Code extensions for this project
├── caddy/
│   └── Caddyfile                         # Reverse proxy / automatic TLS for exposed deployments (--profile edge, #182)
├── init-db/                              # Baked into the finance-migrate image at /roles, /seeds (#224); nothing here is a postgres initdb hook any more (#225)
│   ├── roles/                            # Cluster setup (#130, #225), applied by the `migrate` service on every up
│   │   ├── 00-create-databases.sql       # Finances / Finances_Test + the Metabase role & DB (step 0, #225)
│   │   ├── 01-create-roles.sql           # finance_app / finance_importer / finance_bi (cluster-global)
│   │   ├── 02-grants.sql                 # Per-database grant matrix; revokes then grants, so it converges
│   │   ├── 03-metabase-role.sql          # Converges the Metabase metadata role — attributes, ownership, password (#239, #189)
│   │   ├── 04-glitchtip-role.sql         # Converges GlitchTip's role — same shape as 03, for the error-tracking DB (#232)
│   │   └── assert-grants.sql             # Catalog assertions for the matrix — the CI grant gate
│   └── seeds/                            # Applied by the `migrate` Compose service after migrations
│       ├── shared-lookups.sql            # account_type_categories + transaction_types + the protected transaction_categories row (both DBs, every run — must stay additive, #187)
│       ├── finances-test-mock-data.sql   # account_types, transaction_categories, accounts, ~400 txns (Finances_Test only)
│       └── rebuild-balance-history.sql   # CALLs rebuild_all_account_balances() for Finances_Test post-seed
└── scripts/
    ├── Dockerfile                           # finance-backup image (FROM postgres — pg_dump must match the server) (#224)
    ├── build.sh                             # Stamped local build of all four images
    ├── update-account-balance-history.sql   # CALLs rebuild_all_account_balances() (manual / --profile init) — baked at /scripts
    ├── backup.sh                            # Scheduled pg_dump with retention pruning (pg-backup service) — baked at /scripts
    ├── restore.sh                           # Restore a dump into a clean database (#122) — baked at /scripts
    ├── check-compose-owner.sh               # Refuses `make up` and `make down` when another folder started the stack (#133)
    ├── check-deploy-parity.sh               # CI gate: deploy/compose.yml still matches docker-compose.yml (#227)
    ├── pack-bundle.sh                       # Packs + stamps finance-stack-X.Y.Z.tar.gz — release.yml and deploy-smoke.yml (#347)
    ├── test-env-file-get.sh                 # deploy-smoke.yml: deploy.sh reads .env values the way Compose does (#485)
    ├── check-trivy-suppressions.sh          # CI report: .trivyignore entries that no longer match a finding (#291) — never fails the build
    ├── verify-db-roles.sh                   # Grant matrix + behavioral privilege check per role (#130) — baked into finance-migrate
    └── dev-process/                         # Synced from the shared dev process: the scripts its workflows and checks run, and release.mjs, the version calculator
```

## Where a formula goes

A financial formula, which works out a figure from amounts, goes in `app/lib/metrics/`, with unit
tests that include what it gives when there's nothing to divide by. A file there never reads the
database: the query passes in what it read, and lint refuses an import that could
([Issue #712](https://github.com/aellington89/finance-stack/issues/712)).

What stays out:

- **Which balances count, and adding up rows.** The database's views decide which accounts count on a
  day, and the queries in `app/lib/queries/` read them and add up transactions
  ([ADR 0012](decisions/0012-a-database-view-decides-which-balances-count.md)).
- **Sums of the rows a screen shows,** such as a donut's center total. They're part of what's drawn.
- **How a figure looks:** its format, color band, and chart shape. Formatting is in
  `app/lib/format/`, and the rest is beside the component that draws it. So is the order a component
  shows its rows in, such as `sortByUrgency()`, though a function that builds a table's rows can
  return them in order.
