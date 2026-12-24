# Documentation

## Strategy

Finance Stack documentation is split by purpose. The root [README](../README.md) is the **entry point** — overview, stack, security, quick start, and links out. The guides in this `docs/` folder hold **focused operational and reference content** (deployment, database, schema changes, testing, the importer, and project structure). [`CHANGELOG.md`](../CHANGELOG.md) (release history, with tagging and release conventions in [Releases & tagging](releases.md)) and [`CONTRIBUTING.md`](../CONTRIBUTING.md) (dev workflow, conventions, and the release process) round out the set.

Planning lives outside the repository: the roadmaps are GitHub [Projects](https://github.com/aellington89/finance-stack/projects). Decisions that are costly to reverse are recorded in [`docs/decisions/`](decisions/README.md). Designs too big for an issue go in [`docs/design/`](design/README.md).

## Guides

- [Using the app](using-the-app.md) — finding your way around, adding accounts and transactions, recurring transactions, budgets and the monthly total, date ranges, balance transfers, a card's or loan's rates and limits, what your debt costs, categories, and checking your version
- [Architecture](ARCHITECTURE.md) — the services and their profiles, the database roles, and how data flows: an app request and the audit log, imports, backups, releases, and the data model
- [Authentication](auth.md) — the auth model, first-user CLI, `AUTH_SECRET`, and password resets
- [Database](database.md) — schema, views, balance history, balance transfers, recurring transactions, budgets and the monthly total, liability terms, first-launch init, the seed data, roles and privileges, and the test database
- [Deployment & exposure](deployment.md) — installing and upgrading a release, rollback and database restore, and the trusted-network vs public-internet posture
- [Secrets](secrets.md) — every credential, how production sources them, rotation, and what keeps them out of the repo and the images
- [Audit log](audit-log.md) — how mutations are recorded, who gets attributed, reading the log, and retention
- [Input validation & error messages](input-validation.md) — the per-action validation checklist, the SQL parameterization rule, and what a user is allowed to see
- [Observability](observability.md) — structured JSON logs, where errors are captured, redaction, and the error-tracking backend
- [Schema changes](schema-changes.md) — making schema changes and adopting migrations on existing databases
- [Backups](backups.md) — the scheduled backup service, retention, and disaster recovery
- [Testing](testing.md) — running tests and the static lookup-table fixtures
- [Importer](importer.md) — the importer service and adding new import types
- [Project structure](project-structure.md) — repository layout and directory tree
- [Development process](PROCESS.md) — how work moves from an issue to a release: Finance Stack's additions to the shared dev process, and where it differs
- [Releases & tagging](releases.md) — versioning, the `vX.Y.Z` tag convention, and how releases map to `CHANGELOG.md`
