# Finance Stack — Next.js application

Custom finance application built with Next.js 16, TypeScript, Tailwind CSS v4, and Drizzle ORM.

## Development

```bash
# Install dependencies, and turn on the pre-commit hook (it needs gitleaks: ../CONTRIBUTING.md)
npm install

# Copy environment file and configure DATABASE_URL + AUTH_SECRET
cp .env.local.example .env.local

# Create a user to sign in with (prompts for a password)
npm run auth:create-user -- <username>

# Start dev server (Turbopack, port 3001)
npm run dev

# ...or on port 3003, while the stack's finance-app container holds 3001
npm run dev:verify
```

The app is available at http://localhost:3001, or http://localhost:3003 with `npm run dev:verify`. The two share sign-in cookies, because browsers don't scope cookies by port, so signing in to one signs you out of the other: use a private window for one of them when both are up. `DATABASE_URL` in `.env.local` should point to `Finances_Test` for safe local development, and `AUTH_SECRET` (generate with `openssl rand -base64 33`) signs the session cookies. All app pages require sign-in — see [docs/auth.md](../docs/auth.md).

The server also runs the recurring-transaction scheduler, 30 seconds after it starts and then hourly ([docs/database.md](../docs/database.md#recurring-transactions)). Against `Finances_Test` that creates any due template's rows like production would. Set `RECURRING_SCHEDULER=off` to run without it; the E2E suite does. The timer keeps the code it started with, so restart the dev server after changing anything under `lib/recurring/`.

## Scripts

| Script | Description |
|---|---|
| `npm run dev` | Start dev server with Turbopack on port 3001 |
| `npm run dev:verify` | Start the dev server on port 3003, for checking a change while the `finance-app` container holds 3001 |
| `npm run build` | Production build (outputs to `.next/standalone`) |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Type-check the whole app, tests and scripts included (generates Next's route types first) |
| `npm test` | Run all tests |
| `npm run test:unit` | Unit tests only (no DB required) |
| `npm run test:jsdom` | Component and hook tests under jsdom only (no DB required) |
| `npm run test:integration` | Integration tests (requires `Finances_Test` DB) |
| `npm run test:coverage` | Run all tests with coverage; **fails if a threshold is missed** (report in `coverage/`) |
| `npm run test:e2e` | Playwright end-to-end suite (builds the app, serves it on `:3100`) |
| `npm run test:e2e:ui` | The same suite in Playwright's UI runner |
| `npm run check:changelog` | Changelog gate: the version, the newest section and its `**Migration:**` marker agree |
| `npm run check:docs` | Docs gate: the guide indexes, and the lint over every markdown file |
| `npm run check:seed-references` | Seed gate: the ids the code relies on match the seed files |
| `npm run check:audit` | Dependency audit gate, with the allowlist in `.audit-allowlist` |
| `npm run db:generate` | Generate a migration file from a `schema.ts` change |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:pull` | Introspect DB into `schema.ts` (inspection only — `schema.ts` is the source of truth) |
| `npm run auth:create-user -- <username>` | Create a user / reset a password (targets `DATABASE_URL`) |

## Testing

Tests use Vitest, split into projects by what each one needs, plus a Playwright suite:

- **Unit tests** (`tests/unit/**/*.test.ts`) — pure functions, Zod schemas, utilities. No database connection needed.
- **jsdom tests** (`tests/unit/**/*.test.tsx`) — React components and hooks, mounted with Testing Library. No database connection needed.
- **Integration tests** (`tests/integration/`) — server actions against `Finances_Test`. Requires `DATABASE_URL` set to the test database.
- **E2E tests** (`e2e/`) — Playwright, in a browser against the production build. The main spec drives the core money path: sign in → create an account → post a transaction → assert the dashboard Net Worth KPI moved by exactly that amount. A few more check [what only a browser can show](../docs/testing.md#the-exceptions). Also requires `Finances_Test`.

Both DB-backed suites assert that `DATABASE_URL` contains `Finances_Test` before anything runs, preventing accidental execution against production — one shared check in `tests/support/assert-test-database.ts`.

To seed the test database with sample data, see [docs/database.md](../docs/database.md#test-database).

The E2E suite reports no coverage and is deliberately outside the denominator; see [docs/testing.md](../docs/testing.md#end-to-end-tests) for how it runs, why the main spec is one path, and the one-line mutation that proves it can still fail.

Coverage thresholds are enforced by `npm run test:coverage`, which is what CI runs — as one step, not as separate unit and integration steps. See [docs/testing.md](../docs/testing.md#coverage) for the current thresholds, what is and is not in the denominator, and the three glob traps in `vitest.config.ts` worth knowing before editing it.

## Schema changes

`drizzle/schema.ts` is the source of truth. Edit it, then run `npm run db:generate -- --name <desc>` to produce a versioned migration in `drizzle/migrations/`. See [Making schema changes](../docs/schema-changes.md#making-schema-changes) for the full workflow.

See the [documentation index](../docs/README.md) for the full project guide set.
