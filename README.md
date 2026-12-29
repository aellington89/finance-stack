# Finance Stack

A containerized personal finance data warehouse for aggregating, storing, and visualizing multi-account financial data.

## Stack

| Service | Description | Local Port |
|---|---|---|
| PostgreSQL 18 | Primary database | 5433 (loopback only) |
| migrate | One-shot job on every start: creates the databases and roles, applies migrations, seeds lookups | — |
| Next.js 16 | Custom finance application | 3001 |
| importer | File ingestion (polls `imports/` subfolders, skips what it has already imported) | — |
| pg-backup | Daily `pg_dump` of the databases to `./backups/` | — |
| Metabase | BI dashboards and analytics (optional, `bi` profile) | 3000 (loopback only) |
| GlitchTip | Self-hosted error tracking (optional, `errors` profile) | 8000 (loopback only) |
| Caddy | TLS termination for exposed deployments (optional, `edge` profile) | 80, 443 |

The optional services run only when you list their profile in `.env`, for example `COMPOSE_PROFILES=bi`. See [Services and profiles](docs/deployment.md#services-and-profiles) for what each service is for, why it starts by default or doesn't, and the one-shot `init-script` balance rebuild.

## Security

The app requires **session-based sign-in** (Auth.js with a username/password stored in the `users` table). All application pages and every server action reject unauthenticated requests; only the landing page, the sign-in page, and `/api/health` are public. There is no self-registration — create the first user (or reset a password) with the CLI:

```bash
cd app
npm run auth:create-user -- <username>
```

On a deployment there is no checkout to run that from, so the same CLI ships in the `finance-migrate` image: `docker compose run --rm --entrypoint npm migrate run auth:create-user -- <username>`.

Sign in at http://localhost:3001/login and sign out from the sidebar footer. See [docs/auth.md](docs/auth.md) for the full model, the `AUTH_SECRET` requirement, and password resets.

At the data tier, Postgres and Metabase publish their host ports on **loopback only**, and each service connects as its own **least-privilege role** rather than the `postgres` superuser: the app has no DDL and is read-only on `users`, the importer can only append — transactions and its own import log, with no `UPDATE` or `DELETE` on any table; the balances its rows change are recomputed by a database function it may call — and Metabase reads through a role that cannot touch `users` or `audit_log` and cannot write. Exactly one login role in the cluster is a superuser — the maintenance identity the one-shot jobs run as — and CI asserts that for *every* role, not a list of the expected ones. See [docs/database.md](docs/database.md#roles--privileges) for the grant matrix and how to verify it.

At the edge, every response carries a **content security policy** and the usual hardening headers (HSTS, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`), sign-ins are **rate limited** to five failures per username per 15 minutes, and server actions to 120 per user per minute.

**The default posture is still a trusted network** — localhost, a LAN, a VPN, Tailscale or similar — because the app speaks plain HTTP and nothing else encrypts it. Exposing it to the internet means putting TLS in front: a `caddy` service ships for exactly this, switched off, and runs once `PUBLIC_HOSTNAME` is set and `edge` is listed in `COMPOSE_PROFILES` in `.env`. See [docs/deployment.md](docs/deployment.md) for the two postures, the full checklist for going public, and what each control does and does not cover.

Credentials are sourced from a single `.env` file on the deployment host — never committed, never baked into an image, and enforced by ignore-rule tests plus a full-history secret scan in CI. See [docs/secrets.md](docs/secrets.md) for the inventory, the production sourcing model, and rotation.

## Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- [Node.js 26](https://nodejs.org/), the version the images and CI run — for the Next.js application, **local development only**. A deployed server needs neither Node nor a checkout; see [Deploying to a server](#deploying-to-a-server).
- [gitleaks](https://github.com/gitleaks/gitleaks) 8.20.0 or later, only for committing to this repository: the [pre-commit hook](CONTRIBUTING.md#pre-commit-hook) refuses a commit without it.
- GNU make, optional, for the short [make targets](#make-targets). Each one's plain command is listed beside it.

## Getting started

### 1. Set up environment variables

```bash
cp .env.example .env
```

Edit `.env` and replace **every** `changeme` placeholder with your own value — including the three `FINANCE_*_DB_PASSWORD` service-role passwords, which are required (the migrate service aborts rather than create a login role with a blank password). Keep them URL-safe, since they go into connection strings. Generate a real `AUTH_SECRET` (signs the session cookies):

```bash
openssl rand -base64 33
```

> **Upgrading a stack from before 0.2.0?** `FINANCE_APP_DB_PASSWORD`, `FINANCE_IMPORTER_DB_PASSWORD` and `FINANCE_BI_DB_PASSWORD` are new in it. Copy them from `.env.example` into your `.env`, then `docker compose up` — the migrate service creates the roles and applies their grants to your existing databases. No manual SQL, no data migration. If you use Metabase, re-point its Finances connection at a least-privilege role — and check what it is set to first, since that step is manual and easy to have never done ([docs/database.md](docs/database.md#pointing-metabase-at-a-least-privilege-role)).

### 2. Start the stack

```bash
make up        # or, without make: docker compose up -d --build
```

This will:
1. Start PostgreSQL and wait until it is healthy
2. Run the `migrate` service: applies pending Drizzle migrations to `Finances` and `Finances_Test`, then seeds lookup data
3. Build and start the Next.js finance application
4. Start the importer service
5. Start `pg-backup`, which takes its first dump straight away and then one a day
6. Start any optional services listed in `COMPOSE_PROFILES`

The `importer` service polls subdirectories under `imports/` every 60 seconds and routes files to matching parsers. See [docs/importer.md](docs/importer.md) for setup and adding new import types.

### Start Metabase (optional)

Metabase is behind the `bi` profile and does not start by default. To run it, add the profile to `.env` and start the stack as usual:

```bash
COMPOSE_PROFILES=bi          # in .env
make up                      # or, without make: docker compose up -d --build
```

Declared in `.env`, it starts and stops with the rest of the stack. `docker compose --profile bi up -d` works too, but then a plain `docker compose down` removes Metabase and a later plain `up` won't bring it back.

### 3. Set up the Next.js application (local development only)

> **Note:** Steps 3 and 4 are for local development only. When running
> `docker compose up`, the Next.js app is built and started automatically
> inside a container.

```bash
cd app
cp .env.local.example .env.local
npm install
```

`npm install` also turns on the [pre-commit hook](CONTRIBUTING.md#pre-commit-hook), which checks each commit for secrets, lint errors and type errors.

Edit `app/.env.local`, set `DATABASE_URL` to match your PostgreSQL credentials from `.env`, and set a real `AUTH_SECRET` (`openssl rand -base64 33`).

Create a user to sign in with (the dev `.env.local` points at `Finances_Test`; run with `DATABASE_URL` overridden to target another database):

```bash
npm run auth:create-user -- <username>
```

### 4. Start the Next.js dev server (local development only)

```bash
cd app
npm run dev:verify   # http://localhost:3003, beside the stack from step 2
# npm run dev        # http://localhost:3001, once its finance-app container is stopped
```

Both start the same dev server with Turbopack for fast refresh. The stack's `finance-app` container holds 3001, so `npm run dev` can't bind it until that container is stopped, and `npm run dev:verify` is the one to use beside it. From the repository's root, `make test` and `make lint` run the app's tests and its linter.

### 5. Access the services

- **Finance App:** http://localhost:3001
- **Metabase:** http://localhost:3000 (requires the `bi` profile; loopback only)
- **GlitchTip:** http://localhost:8000 (requires the `errors` profile and the `GLITCHTIP_*` settings, [Observability](docs/observability.md#self-hosting-the-backend); loopback only)
- **PostgreSQL:** `localhost:5433` (database: `Finances`) — loopback only, so use `localhost`, not the host's LAN address. Connect as `postgres` for admin work; the services use their own restricted roles ([grant matrix](docs/database.md#roles--privileges)).

## Stopping the stack

```bash
make down      # or, without make: docker compose down
```

This stops the optional services listed in `COMPOSE_PROFILES` too. Data is persisted in Docker volumes and will be available on next startup.

## Make targets

Short names for the everyday development commands. Run them from the repository's root.

| Target | Runs |
| --- | --- |
| `make`, `make help` | Lists the targets, and does nothing else |
| `make up` | The check below, then `docker compose up -d --build` |
| `make down` | The check below, then `docker compose down`, which keeps the data volumes |
| `make test` | `npm test` in `app/`. The integration tests need the stack running and `app/.env.local` ([Testing](docs/testing.md)). |
| `make lint` | `npm run lint` in `app/` |
| `make db-reset` | Rebuilds the test database, `Finances_Test`, with fresh dates and this checkout's migrations. It touches no other database ([what it checks first](docs/database.md#refreshing-finances_test-dates-age-out)). |
| `make logs-importer` | `docker compose logs -f importer` |

An [installed release](#deploying-to-a-server) uses the same Compose project name as a checkout, so starting or stopping one on the same machine would replace or stop the other. `make up` and `make down` refuse, name the other folder, and change nothing when any of the stack's containers, running or stopped, was started from another folder. Another worktree of this repository counts as one. If that folder is gone, such as a removed worktree, run `docker compose -p finance-stack down` from a folder that has no Compose file: it removes the containers and keeps the data volumes.

The check has three limits:

- It covers only the `make` targets. `docker compose up` and `docker compose down` typed by hand don't run it, so without make, run `scripts/check-compose-owner.sh` first: it prints nothing when it's safe to go on.
- A stack that has been taken down has no containers left to check. `make up` then starts this checkout on the data volume that stack used, and applies this checkout's migrations to it. Don't run it on a machine whose installed stack is only down for now.
- It can refuse this checkout's own stack on Windows. In Git Bash it always does, because it can't compare the Windows folders that `docker` records there, so use a checkout and a shell in WSL, where either the Linux or the Windows `docker` works. In WSL it does when the stack was started from a folder typed with other capitals, such as `c:\users` for `C:\Users`. Run `docker compose down` where you started it, then `make up`.

## Deploying to a server

Getting started above is the **development** path — a checkout, Node, and a build
on your machine. A server gets none of that. Every release attaches
`finance-stack-X.Y.Z.tar.gz` to its [GitHub Release](https://github.com/aellington89/finance-stack/releases);
it unpacks to `/opt/finance-stack/`, pulls four published images from GHCR, and
needs only Docker Engine and the Compose plugin on the host:

```bash
tar xzf finance-stack-X.Y.Z.tar.gz && cd finance-stack-X.Y.Z
cp .env.example .env && chmod 600 .env   # then replace every `changeme`
./deploy.sh
```

`deploy.sh` is the upgrade command too: it takes a database dump **before** any
migration runs, aborts if that dump fails, health-gates the result against
`/api/health`, and rolls back automatically if the new version never reports
healthy. Since Drizzle generates no down migrations, that dump is the only route
back across a schema change — which is why each release declares a
`**Migration:**` marker saying whether a rollback needs it.

See [docs/deployment.md](docs/deployment.md) for the full runbook: first install,
creating the first user, upgrading, rollback, database restore, backups, and
pointing Metabase at its read-only role.

## Backups

The `pg-backup` service runs a scheduled `pg_dump` of the `Finances`,
`metabase` and `glitchtip` databases into `./backups/` (default daily, 14-day retention). It
starts automatically with `docker compose up`. Restore the newest dump into a
throwaway database with:

```bash
docker compose exec pg-backup /scripts/restore.sh --force Finances Finances_Restore_Check
```

See [docs/backups.md](docs/backups.md) for configuration, full disaster
recovery, and the weekly restore-smoke CI check.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev workflow, commit conventions, CI gates, changelog habits, and the release process.

## Documentation

- [Using the app](docs/using-the-app.md) — finding your way around, adding accounts and transactions, recurring transactions, budgets and the monthly total, date ranges, balance transfers, a card's or loan's rates and limits, what your debt costs, categories, and checking your version
- [Contributing](CONTRIBUTING.md) — dev workflow, conventions, and the release process
- [Architecture](docs/ARCHITECTURE.md) — the services and their profiles, the database roles, and how data flows: an app request and the audit log, imports, backups, releases, and the data model
- [Authentication](docs/auth.md) — the auth model, first-user CLI, `AUTH_SECRET`, and password resets
- [Database](docs/database.md) — schema, views, balance history, balance transfers, recurring transactions, budgets and the monthly total, liability terms, first-launch init, the seed data, roles and privileges, and the test database
- [Deployment & exposure](docs/deployment.md) — installing and upgrading a release, rollback and database restore, and the trusted-network vs public-internet posture
- [Secrets](docs/secrets.md) — every credential, how production sources them, rotation, and what keeps them out of the repo and the images
- [Audit log](docs/audit-log.md) — how mutations are recorded, who gets attributed, reading the log, and retention
- [Input validation & error messages](docs/input-validation.md) — the per-action validation checklist, the SQL parameterization rule, and what a user is allowed to see
- [Backups](docs/backups.md) — the scheduled backup service, retention, and disaster recovery
- [Observability](docs/observability.md) — structured JSON logs, where errors are captured, redaction, and the error-tracking backend
- [Schema changes](docs/schema-changes.md) — making schema changes and adopting migrations on existing databases
- [Testing](docs/testing.md) — running tests and the static lookup-table fixtures
- [Importer](docs/importer.md) — the importer service and adding new import types
- [Project structure](docs/project-structure.md) — repository layout and directory tree
- [Development process](docs/PROCESS.md) — how work moves from an issue to a release: Finance Stack's additions to the shared dev process, and where it differs
- [Decisions](docs/decisions/README.md) — the architecture decision records: the choices that are costly to reverse, and why they were made
- [Releases & tagging](docs/releases.md) — versioning, the `vX.Y.Z` tag convention, and how releases map to `CHANGELOG.md`
- [Milestones](https://github.com/aellington89/finance-stack/milestones) and [Projects](https://github.com/aellington89/finance-stack/projects) — the roadmap: one milestone per phase, and what is planned and in flight
- [Changelog](CHANGELOG.md) — release history and version notes
