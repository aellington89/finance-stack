# Contributing to Finance Stack

Welcome. This document codifies the conventions, workflow, and release process
used in this repo. It's a thin guide — see [docs/](docs/README.md) for deep
dives on specific topics.

## Local development

Follow the [Getting started](README.md#getting-started) section in the root
README to get the stack running (`make up`, or `docker compose up -d --build`).
[Make targets](README.md#make-targets) lists the other short commands. For
Next.js local development (outside Docker), see [app/README.md](app/README.md),
which lists all npm scripts (dev server, lint, typecheck, test, db:*). For the
test database setup, see [docs/database.md](docs/database.md).

The app requires sign-in ([docs/auth.md](docs/auth.md)): set `AUTH_SECRET` in
`app/.env.local` (`openssl rand -base64 33`) and create a dev user with
`npm run auth:create-user -- <username>` before using the UI.

## Pre-commit hook

`.githooks/pre-commit` checks what a commit stages before git makes it, and refuses the
commit if it finds a problem:

1. **Secrets:** gitleaks, over everything staged. It names the rule, file and line, and never
   prints the secret.
2. **Lint:** ESLint, on the staged JavaScript and TypeScript in `app/`. Warnings don't refuse
   a commit.
3. **Types:** `npm run typecheck`, over the whole app, when a JavaScript or TypeScript file in
   `app/` is added, changed, renamed, moved or deleted.

Lint and types run on a copy of what's staged, so a file you forgot to stage fails the check,
and an unstaged edit doesn't. The hook never writes to your working tree. Expect about three
seconds with code staged, eight the first time, and under one without.

**To set it up,** once per clone:

1. Install gitleaks **8.20.0 or later**. On macOS, run `brew install gitleaks`. On Linux,
   download the archive for your machine from its
   [releases](https://github.com/gitleaks/gitleaks/releases), check it against the release's
   `checksums.txt`, and put `gitleaks` on your `PATH`, such as in `~/.local/bin`. A
   distribution's package can be too old: 8.19 passes a staged secret, so the hook refuses it,
   along with a build that doesn't report its version.
2. Run `npm install` in `app/`. That points git at `.githooks/`, for the clone and all its
   worktrees. If your npm ignores scripts, run `git config core.hooksPath .githooks` instead.

A new worktree needs its own `npm install` in `app/` before a commit there can stage code.
While `core.hooksPath` is set, git ignores any hooks of your own in `.git/hooks`.

**If gitleaks is wrong** about a value, end its line with a `gitleaks:allow` comment and say
why, since CI's scan would refuse it too. `git commit --no-verify` skips the whole hook. CI
still runs every check, but by then a secret has been pushed to a public repository, and has to
be rotated.

**What it can't see:**

- A commit git makes without running `pre-commit`, such as a merge with no conflicts or most
  of a rebase.
- A secret in a file git treats as binary. CI's scan misses these too.
- A secret that a `textconv` diff driver in your own git config hides from `git diff`.
- A type error caused by a change to `app/tsconfig.json` or `app/package.json` alone, since no
  JavaScript or TypeScript file is staged.
- Python, shell and SQL, and anything outside `app/`, beyond the secret check. Tests don't run
  either.

## Branching & pull requests

Branches and pull requests follow the shared dev process
([docs/PROCESS.md](docs/PROCESS.md)):

- **`master`** is the only long-lived branch, and every PR targets it.
- **One branch per PR, and a PR a reviewer can read in one sitting** (about 400
  changed lines): `issue/<n>-<slug>`, cut from `master`. Most issues take one PR.
  A larger one is delivered in the parts its delivery plan lists, each on its own
  `issue/<n>-<slug>` branch and titled `Issue #<n> - <name>: <part>` with
  `Part of #<n>` (the last says `Closes #<n>`) and states its part in the body, as
  "Part 2 of #12's delivery plan"; a workflow adds the merged PR to the plan. A few
  small related issues can share one PR, `Issue #<n>, #<m> - <summary>`
  ([how many pull requests](https://github.com/aellington89/dev_process/blob/main/standards/pull-requests.md#how-many-pull-requests)).
  The other kinds are `release/vX.Y.Z`, `upgrade/<package>-<version>`, `docs/<slug>`,
  `chore/<slug>`, and `spike/<n>-<slug>` for a throwaway prototype that is never
  merged. Dependabot names its own.
- **PR titles:** `Issue #<n> - <name>` (the issue title without its roadmap id),
  with a body that starts `Closes #<n>` and fills in the pull request template.
  The other kinds are `Upgrade: <package> <from> → <to>`, `Release: vX.Y.Z`,
  `Docs: <summary>`, and `Chore: <summary>`. The `Title and description` check
  enforces them; check one before opening it with
  `node scripts/dev-process/check-pr.mjs --title "<title>" --body-file <file>`.
- **Squash-merge** once every gate is green (see [CI gates](#ci-gates) below), so
  the PR title is the commit that lands on `master`.

## Planning

The roadmap is GitHub [milestones](https://github.com/aellington89/finance-stack/milestones),
one per phase, named `Phase N — <theme>`; the
[Projects](https://github.com/aellington89/finance-stack/projects) board shows what
is planned and what is in flight. There is no roadmap file in the repository.
New issues come from the shared issue forms (feature, bug, spike, and upgrade). A
feature is titled `<N>.<n> · <name>` in its phase, and a follow-up or bug on it
adds a counter: `<N>.<n>.<m> · <name>`.

## Commit messages

On an issue branch: **`Issue #N - <short imperative>`**. On any other branch:
`<Kind>: <summary>`, such as `Docs:`, `Chore:`, `Upgrade:`, or `Release: vX.Y.Z`.

```
Issue #150 - Centralize date-range validation
Issue #155 - Add CI gate: SEED_REFERENCES names must match shared-lookups.sql
Issue #174 - Add CONTRIBUTING.md (dev workflow, conventions, release process)
```

Every commit that closes or advances an issue should carry the issue number.
The squash merge replaces a branch's commits with its PR title, so the title is
what lands on `master`.

## CI gates

CI runs on every push to `master`, every `v*` tag, and all PRs. Most of the gates below run in
the `ci` job, and can fail a build before lint and tests even run. Deploy-bundle
parity and the image scan run in the parallel `image` job, the end-to-end suite
in `e2e`, and the deploy smoke in a workflow of its own. All are fast to satisfy
locally:

### Dev process check

The first step in `ci`. Fails if a file synced from the shared dev process (the
ones `.dev-process.json` lists) was edited here, or if `CLAUDE.md`,
`docs/PROCESS.md` or `CHANGELOG.md` lacks a part the process reads.

**Fix:** undo the edit to a synced file and make it in `dev_process` instead
([docs/PROCESS.md](docs/PROCESS.md)), or add the part it names. From the
repository root:

```sh
node scripts/dev-process/check-process.mjs
```

### Schema-drift gate

Fails if `app/drizzle/schema.ts` has been edited without a matching migration.

**Fix:** from `app/`:

```sh
npm run db:generate -- --name <short-description>
```

Commit `schema.ts` and the generated migration together in the same PR. See
[docs/schema-changes.md](docs/schema-changes.md) for the full workflow,
including the **immutable-migration rule** (never hand-edit an applied `.sql`
file — ship a follow-on migration instead).

### Seed-reference gate

Two assertions over `init-db/seeds/shared-lookups.sql`:

1. Every entry in `app/lib/constants/reference-ids.ts` (`SEED_REFERENCES`
   table/id/name tuples) matches a row in the seed.
2. Every statement in the seed is additive and safe to re-run — `INSERT … ON
   CONFLICT DO NOTHING`, `SELECT setval(…)`, `UPDATE … WHERE <guard>`. No
   `DELETE`, `TRUNCATE`, `DROP`, `ALTER`, `ON CONFLICT DO UPDATE`, or unguarded
   `UPDATE`.

The second exists because the migrate service applies that file to the **live
`Finances` database on every run**, not just to an empty one (Issue #187) — so
anything destructive added there reaches real user data on the next
`docker compose up`. CI pairs this static check with a behavioral **reference
backfill gate** that drops a canonical row from a populated throwaway database,
re-applies the seed, and asserts the row returns with user data untouched.

**Fix:** run locally, then keep the two files in sync:

```sh
cd app && npm run check:seed-references
```

### Role privilege gate

Fails if the database service roles don't hold exactly the privileges
`init-db/roles/02-grants.sql` is meant to establish — too few or too many. Most
often tripped by a migration that adds a table or view the narrow
`finance_importer` / `finance_bi` roles need, since those grants are
enumerated by hand (`finance_app` is covered automatically).

A second way to trip it: bringing a table into the audit set
([docs/audit-log.md](docs/audit-log.md)). The trigger itself needs no grant — it
is `SECURITY DEFINER` — but a new *view* over the log does, and `audit_log` must
stay `SELECT`-only for `finance_app` in both `02-grants.sql` and
`assert-grants.sql` or the negative assertions fail.

**Fix:** update `init-db/roles/02-grants.sql`, then verify against a running
stack:

```sh
docker compose run --rm --entrypoint bash migrate /scripts/verify-db-roles.sh Finances_Test
```

See [Roles & privileges](docs/database.md#roles--privileges).

Three steps after it check the role setup itself:

- **Attribute gate negative check** makes a real violation, such as a login role
  with `SUPERUSER`, and fails if `init-db/roles/assert-grants.sql` still passes.
- **Password rotation gate** rotates `MB_DB_PASS` through `03-metabase-role.sql`,
  and fails if the old password still connects or the new one doesn't.
- **Superuser preflight gate** fails if `app/scripts/preflight-superuser.sh`
  passes when `POSTGRES_PASSWORD` doesn't match the stored password, or if its
  message no longer names the fix.

**Fix:** correct the file the error names. See
[Rotating a role password](docs/database.md#rotating-a-role-password).

### Test database reset gate

Fails if `make db-reset` doesn't bring `Finances_Test` back with its seeded
accounts, their balances and the importer's grant, if a table added to `Finances`
doesn't survive it, or if it drops `Finances_Test` while another session has it
open. It runs last in the `ci` job, after the tests, because it replaces their
database.

**Fix:** correct `app/scripts/reset-test-db.mjs`, then run `make db-reset`. See
[Refreshing Finances_Test](docs/database.md#refreshing-finances_test-dates-age-out).

### Changelog gate

Fails if `app/package.json` version doesn't equal the newest released version
in `CHANGELOG.md`, if that release doesn't declare a valid `**Migration:**`
marker, if a release declaring `**Migration:** breaking` didn't increment its
major version (pre-1.0 releases exempt), if a section declaring
`**Migration:** breaking` has no entry that starts `**Breaking:**`, or (on a `v*`
tag push) if the tag isn't a well-formed `vX.Y.Z` matching that version.

**Fix:** run locally before pushing:

```sh
cd app && npm run check:changelog
```

If you're not cutting a release, simply ensure you haven't accidentally bumped
`package.json` without also closing the `CHANGELOG.md` section.

**Migration marker** — every released section carries one line declaring how the
release can be rolled back
([#277](https://github.com/aellington89/finance-stack/issues/277)):

```markdown
## [0.3.0] - 2026-08-15

**Migration:** backward-compatible
```

`none` (no migration) · `backward-compatible` (the previous app version runs fine
against the new schema, so an image rollback suffices) · `breaking` (rolling back
requires restoring a pre-upgrade dump — there are no down migrations). The gate
requires the marker on the release being tagged and rejects an unrecognized value
anywhere, `[Unreleased]` included; `[Unreleased]` is not required to carry one.
Post-1.0 a `breaking` release must also be a **major** — the marker is what says
an upgrade is one-way, and the gate refuses to let that ship as a patch or minor
([#315](https://github.com/aellington89/finance-stack/issues/315)).
Full guidance on picking a value is in [docs/releases.md](docs/releases.md).

### Deploy-bundle parity gate

The stack is described by two compose files: [docker-compose.yml](docker-compose.yml),
which builds from source for local development, and
[deploy/compose.yml](deploy/compose.yml), which is packed into the release
tarball and run on servers. This gate fails if they have diverged
([#227](https://github.com/aellington89/finance-stack/issues/227)).

**Exactly three differences are permitted**, and the gate asserts each rather
than ignoring it:

1. `build:` blocks — present only in the dev file
2. `image:` — the deploy file carries the `${IMAGE_REGISTRY}/…:${APP_VERSION}` prefix
3. `finance-app` ports — all interfaces in dev, `127.0.0.1` in deploy

Anything else — a resource limit, healthcheck, `depends_on` condition,
environment entry, profile or label — must match. It also compares the two
`.env.example` variable sets, which may differ only by `APP_VERSION` and
`IMAGE_REGISTRY`.

**Fix:** make the same edit in both files, then:

```sh
./scripts/check-deploy-parity.sh
```

The diff it prints is of the rendered `docker compose config` output, so it
points at the resolved value rather than the line you typed.

Every profile is rendered, and the list comes from the files themselves
([#185](https://github.com/aellington89/finance-stack/issues/185)). It used to be
four names typed into the script, so a fifth profile would have escaped the
comparison entirely. The two files must also declare the same set of profiles.
Before you add a service, read [Services and
profiles](docs/deployment.md#services-and-profiles). It sets out which services
start by default and which go behind a profile, and lists the other places a new
service has to appear.

**Run it with a Linux `docker`.** From WSL with Docker Desktop's integration off,
`docker` is the Windows binary. That binary sees none of the placeholder
variables the script sets inline, and it renders bind mounts as
`\\wsl.localhost\…` paths. The comparison then fails on every service, whatever
your change. CI's result is the one that counts.

**`deploy/deploy.sh` needs no new variables here.** Its six overrides
(`DEPLOY_SKIP_PULL`, `DEPLOY_HEALTH_TIMEOUT`, `DEPLOY_HEALTH_URL`, and since
[#347](https://github.com/aellington89/finance-stack/issues/347) `DEPLOY_BUNDLE`,
`DEPLOY_RELEASE_URL` and `DEPLOY_SKIP_BUNDLE`) configure the script, not the
stack, so they are plain environment variables documented in the script header
and the bundle README. Adding one to `deploy/.env.example` would fail this gate,
which allows exactly two deploy-only names.

The first line of `deploy/compose.yml`, `# finance-stack bundle: unreleased`, is a
comment the packer stamps with the version
([Releases](docs/releases.md#deployment-bundle)). The gate never sees it, and the
dev `docker-compose.yml` does not need one.

### Deploy smoke

`.github/workflows/deploy-smoke.yml` runs `deploy/deploy.sh` end to end and
asserts each guarantee the script advertises
([#228](https://github.com/aellington89/finance-stack/issues/228),
[#347](https://github.com/aellington89/finance-stack/issues/347)). The sequence:

- `scripts/test-env-file-get.sh`, which checks that `deploy.sh` reads each kind
  of `.env` line (inline comments, quotes, escapes, multi-line values, CRLF
  endings, repeated names) to the value `docker compose config` reads
  ([#485](https://github.com/aellington89/finance-stack/issues/485)); run it
  locally the same way, with Docker Compose and python3 installed;
- a first install, then a no-op re-run;
- a same-version refresh from a bundle with deliberate edits, which must be
  installed;
- an upgrade that is made to fail its health gate, and must be rolled back
  files and all;
- malformed bundles, which must change nothing;
- edit conflicts, and an interrupted run.

The job runs weekly and on PRs touching the script, its `.env` reader test,
`deploy/compose.yml`, `deploy/.env.example`, the app's Dockerfile, the pack
script, the Caddyfile, or the backup and restore scripts it invokes.

**The host is a packed bundle, not `deploy/`.** Every step runs in `host/`,
unpacked from what `scripts/pack-bundle.sh` produces, because that is what an
operator receives. The fixtures are that bundle re-packed with edits each
scenario then looks for. The job's member-list assertion fails when a file joins
the bundle: since #347 that file is installed on every host, so add it to the
list deliberately. `DEPLOY_RELEASE_URL` points at a name that never resolves, so
no scenario can lean on GitHub's releases.

The "bad release" costs nothing to maintain: `build.version` is inlined from
`app/package.json` at image build time, so the job tags the *same* image as
`9.9.9` and gets a container that starts, migrates and answers 200 while
reporting the wrong version — exactly the failure the health gate exists for.

A red job here usually means one of these:

- the health poll no longer combines its two conditions;
- `docker compose run` lost its `--no-deps` or `--entrypoint`, which makes the
  backup gate start `migrate`, or hang on `pg-backup`'s sleep loop;
- a message the assertions grep for was reworded;
- a fixture's `sed` no longer matches the `compose.yml` line it edits — the
  fixtures step fails on a missed label, for instance.

To rehearse locally, pack a bundle from your checkout and unpack it somewhere
other than the repo:

```sh
scripts/pack-bundle.sh "$(jq -r .version app/package.json)" /tmp/bundles
```
Shellcheck for the script lives in `backup-smoke.yml` with every other shell file
in the repo.

### Docs gate

`npm run check:docs` runs two checks, and reports both before it fails.

**The indexes.** Every guide in `docs/` is indexed in two hand-maintained lists — `## Guides` in
[docs/README.md](docs/README.md) and `## Documentation` in
[README.md](README.md) — and this fails if either list has fallen behind the
directory, in either direction: a guide nothing links to, or a link to a guide
that no longer exists.

**Fix:** add or remove the entry in **both** lists, following the existing
`- [Title](path) — description` format, then:

```sh
cd app && npm run check:docs
```

Only links inside the list sections count. The root README links several guides
from its prose as well, and a prose link does not make a guide indexed — that is
exactly how `docs/secrets.md` came to be linked twice from the README body while
missing from its Documentation list entirely (Issue #186).

**The lint.** The shared dev_process docs checks run over every markdown file
git tracks or would track, except the files synced from dev_process: relative
links and their `#anchors` resolve, repo paths and `npm run` scripts named in
prose exist, headings are sentence case, and spelling is American.
`CHANGELOG.md` is checked for links only, since a released section describes
the tree as it was. The checks are in `app/scripts/docs-lint.mjs`, a verbatim
copy of dev_process's `lib/docs-lint.mjs`: update it by copying the file again,
after each dev_process upgrade that changes it (docs/PROCESS.md, "Upgrades").
The configuration is in `app/scripts/docs-lint-run.ts`.

**Fix:** correct the line it names. A name that keeps its capitals in a heading
goes in `PROPER_NOUNS` or `NAMED_TERMS`, and a path the docs name that's absent
on purpose, such as a gitignored file you create, goes in `ABSENT_PATHS`, with
its reason.

### Dependency audit gate

Two steps, **both blocking**. Either fails if a dependency carries a HIGH or
CRITICAL advisory:

```sh
cd app
npm run check:audit -- --runtime   # runtime — ships inside the image
npm run check:audit                # the full tree, dev deps included
```

Both wrap `npm audit` with the per-advisory allowlist in
[`app/.audit-allowlist`](app/.audit-allowlist) — same HIGH/CRITICAL gate,
plus step 3 below. They fail closed: an audit report the gate cannot parse is
an error, never a clean tree.

The second subsumes the first, and the split is kept because *which one* goes
red is the diagnosis. Runtime red means the advisory ships to users; build-time
red means it is confined to the toolchain. Same fix procedure, different urgency.

**Fix**, in order of preference:

1. **Bump it** — `npm update <pkg>`, then re-run the audit. This is the common
   case even for transitives, because most advisories are patched within a range
   the lockfile already resolves. Check `npm view <pkg> versions` against the
   advisory's affected range before assuming a bump is unavailable: Issue #194
   was open for months on the belief that the eslint dev tree needed `eslint@10`,
   when four of its HIGH advisories were cleared by a plain lockfile refresh.
2. **Override it** — if the only fix is a major bump, or the package is vendored
   by a dependency (as with next's bundled `postcss` and `sharp`), add an entry
   to `overrides` in `app/package.json` **and** explain it in the `//overrides`
   note alongside. The note is not optional; an unexplained override is
   indistinguishable from a stale one.
3. **Suppress, with an expiry.** If an advisory has no fix at all — `npm audit`
   names no fix, or offers one only as a breaking downgrade — add a dated,
   justified entry to [`app/.audit-allowlist`](app/.audit-allowlist). The file
   documents the required format, which is deliberately
   [`.trivyignore`](.trivyignore)'s: an ID, a reason, and an `exp:` date.

   This is the option that used to read "there is no third option yet", and the
   caveat that sentence carried still applies — it is a last resort, not a first
   one. Work steps 1 and 2 first and say what you found. Issue #194 sat open for
   months on the belief that the eslint dev tree needed `eslint@10`, when four of
   its HIGH advisories were cleared by a plain lockfile refresh.

   Two things are worth knowing before writing an entry. **One entry is one
   advisory, not one package** — npm reports a package as vulnerable both when
   an advisory names it and when it only depends on something vulnerable, so one
   entry clears every package that inherits it while a *new* advisory against
   any of them still goes red. And **a bare entry covers the build-time gate
   only**: suppressing something in the shipped tree takes an explicit `runtime`
   marker on the line, because "it ships to users" is a different decision from
   "it is confined to the toolchain", and that difference should not be crossed
   by omission.

**Stale entries are reported, not enforced**, exactly as for the image gate.
Nothing removes an entry when the advisory is finally fixed upstream — it stops
being reported and the line stays, inert. So the build-time step ends by naming
every entry that no longer matches anything, as warnings, and **it never fails
the build**: a stale entry is not a vulnerability, and a gate that goes red for
tidiness is a gate people stop reading. That reporting is on the build-time step
alone because the full tree is a strict superset of the runtime one, so an entry
unused there is unused everywhere. Unlike
[`scripts/check-trivy-suppressions.sh`](scripts/check-trivy-suppressions.sh),
a local verdict here is trustworthy: it reads `package-lock.json`, the same file
CI reads, not a base image whose cached layer may be weeks stale.

Run the audits before pushing. A red gate on `master` is inherited by every open
Dependabot PR, which is exactly the state in which a real regression on one of
them gets waved through as "the usual red". PR #352 is the worked example: it
sat on an inherited red whose ten HIGH advisories had nothing to do with its own
diff, two of them clearing on a lockfile refresh and the other eight all tracing
to one unfixable advisory.

### Image scan gate

Runs in the parallel `image` job: builds all four service images the same way
`release.yml` does (`docker compose build finance-app migrate importer
pg-backup`), then scans each of them with Trivy. Fails on HIGH/CRITICAL findings
**that have a fix available**, in any of the four.

All four are scanned because all four are *published* — a `vX.Y.Z` tag pushes
each of them to GHCR ([Issue #226](https://github.com/aellington89/finance-stack/issues/226)),
so a base image nobody scanned is a base image a deployment host pulls. The four
scan steps run independently of each other's result, so one red image shows you
the other three's findings in the same run rather than across four.

**Fix**, in order of preference:

1. **Re-run the job.** This is genuinely first for `finance-importer` and
   `finance-backup`: their `python:3.15-slim` and `postgres:18.6` bases are
   rebuilt upstream under the same tag, so an OS-package finding often clears
   with no change in this repo at all.
2. **Remove the vulnerable component** if the image doesn't need it. The runner
   stage deletes npm, npx, yarn and corepack for exactly this reason — the
   standalone server runs `node server.js` and never installs a package, and
   npm's vendored dependencies were contributing 1 CRITICAL and 5 HIGH findings
   that no application-level bump could clear. (The `migrate` stage keeps npm
   deliberately — it runs `npx drizzle-kit` — so expect findings there that
   `finance-app` does not have. It installs a pinned npm over the bundled one
   instead, so a finding in npm's vendored tree is cleared by bumping that pin
   in `app/Dockerfile` ([#441](https://github.com/aellington89/finance-stack/issues/441)),
   once an npm release vendors a fixed copy; until one does, it's step 4, as
   for tar in [PR #520](https://github.com/aellington89/finance-stack/pull/520).)
3. **Rebuild on a patched base image** — the `node:<major>-alpine` base in
   `app/Dockerfile` (the file names the current major in all four stages; a
   *major* bump moves the CI toolchain with it, listed at the `docker` entry in
   [`.github/dependabot.yml`](.github/dependabot.yml)),
   `python:3.15-slim` in `importer/Dockerfile`. **`postgres` in
   `scripts/Dockerfile` is not free to move**: `pg_dump` must stay version-matched
   to the server, so bumping it means bumping `docker-compose.yml` and the
   `postgres:` service containers in both workflows in the same change.
4. **Suppress, with an expiry.** Add a dated, justified entry to
   [`.trivyignore`](.trivyignore) — the file documents the required format. Note
   that one file backs all four scans, so an entry silences its CVE everywhere.
   It is no longer empty: turning the gate on for the other three images required
   seeding ten base-image and bundled-tooling findings. It peaked at fourteen,
   then emptied — [#303](https://github.com/aellington89/finance-stack/issues/303)
   deleted eight that had gone stale, three debian 13.7 entries replaced the one
   OpenSSL entry that went stale after them and went stale in turn once
   `postgres:18.6` was rebuilt, the two `python:3.14-slim` entries went when the
   importer image stopped shipping pip, and the last six, copies npm itself
   vendors inside `finance-migrate`, went when a pinned npm shipped fixed ones
   ([#441](https://github.com/aellington89/finance-stack/issues/441)). It holds
   twenty-two today, all for the tar that npm vendors, which no npm release had
   fixed when [PR #520](https://github.com/aellington89/finance-stack/pull/520)
   added seventeen of them; two more followed on 2026-12-04, one on 2026-12-06,
   and two on 2026-12-08. Read those before adding another — yours may already
   be covered, as three of the four added in
   [#291](https://github.com/aellington89/finance-stack/issues/291) were by an
   entry already sitting there for the same fixed version.

   **Check step 1 before reaching for this, and say what you found.** An entry
   whose justification is "clears on an upstream rebuild" is only honest if the
   rebuild has not already happened. Docker Hub's
   `https://hub.docker.com/v2/repositories/library/<image>/tags/<tag>` reports
   `last_updated`; if that is older than the advisory, re-running the job cannot
   help and suppression is the right call. Record that in the entry.

**Stale suppressions are reported, not enforced.** Nothing removes an entry when
the base is finally rebuilt — the CVE stops being reported and the line stays,
still silencing that ID on all four images. `exp:` stops a suppression working
but does not delete it, and it fires months after the fact. So the `image` job
ends with `scripts/check-trivy-suppressions.sh`, which re-reads the images with
Trivy's `--show-suppressed` and emits a warning annotation for every entry that
no longer matches a finding anywhere. **It never fails the build** — a stale entry
is not a vulnerability, and a gate that goes red for tidiness is a gate people
stop reading.

**Act on what it reports only when it ran in CI**, and then delete the entry *and*
its comment. Run from a workstation it is advisory at best: it scans whatever
images that machine has built, and if their cached base layer is older than the
one CI pulls, packages present in CI's image are simply absent from yours — so
live suppressions look dead. That is not theoretical. In
[#291](https://github.com/aellington89/finance-stack/issues/291) exactly this
deleted two live entries on a local verdict (a three-week-stale
`python:3.14-slim`), and the gate went red on the next push. The script prints a
warning when `CI` is unset for this reason.

Two habits follow. Rebuild with `docker compose build --pull` before believing a
local run. And when checking a package by hand, look where it actually lives —
`setuptools` and `msgpack` are under `pip/_vendor/`, so listing the top level of
`site-packages` "confirms" an absence that isn't real.

If it ever warns that it **could not determine** which suppressions are live,
that is the fail-safe firing rather than a result: suppressed findings come back
under `ExperimentalModifiedFindings`, which is experimental and may be renamed by
a Trivy bump. Fix the script against the current output before trusting any
staleness verdict — the naive reading of a renamed field is "every entry is
stale", which is exactly the answer that would get live suppressions deleted.

**Two files are excluded from scanning outright**, via `skip-files` on the
`finance-migrate` and `finance-backup` steps: drizzle-kit's vendored `esbuild`
binary and the postgres image's `gosu`. Both are stripped third-party Go binaries
that nothing in this repo compiles, so Trivy attributes every Go stdlib advisory
to them and no fix ever arrives; suppressing them by CVE id would re-red the job
every few weeks without ever being actionable. Everything else in both images is
still scanned and still blocks. Do not widen those exclusions to a directory —
the point is that exactly two unfixable binaries are out of scope, not that
vendored code is.

Note that Trivy scans the whole image, not just `app/package.json`, so findings
can come from the base image rather than from anything this repo declares. Check
the reported path before assuming a dependency bump will help.

Reproduce locally (pinned, for the same supply-chain reason the actions are):

```sh
docker compose build finance-app migrate importer pg-backup

for img in finance-app finance-migrate finance-importer finance-backup; do
  echo "=== $img ==="
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$(pwd)/.trivyignore:/.trivyignore:ro" \
    aquasec/trivy:0.72.0 image --severity HIGH,CRITICAL --ignore-unfixed \
    --exit-code 1 --ignorefile /.trivyignore "$img:latest"
done
```

If `docker compose build` can't find `CHANGELOG.md` (or `init-db/`, or
`scripts/`), set `REPO_CONTEXT="$(pwd)"` — the `repo` additional build context
needs an absolute path on some Compose/buildx versions.

### What needs a rebuild

Since [Issue #224](https://github.com/aellington89/finance-stack/issues/224)
every service runs this repo's code from an **image**, not a bind mount, so a
plain `docker compose up` will happily keep running the code the image was built
with. Editing any of these means rebuilding before the change takes effect:

| Edited | Rebuild |
| --- | --- |
| `app/**`, `CHANGELOG.md` | `docker compose build finance-app` |
| `app/drizzle/**`, `app/lib/**`, `app/drizzle.config.ts`, `app/tsconfig.json`, `app/package.json`, `app/package-lock.json` | `docker compose build migrate` as well |
| `init-db/roles/*.sql`, `init-db/seeds/*.sql`, `app/scripts/**`, `scripts/verify-db-roles.sh` | `docker compose build migrate` |
| `importer/poll.py`, `importer/lookups.py`, `importer/heartbeat.py`, `importer/requirements.txt` | `docker compose build importer` |
| `importer/tests/**`, `importer/requirements-dev.txt` | no rebuild — excluded from the build context |
| `scripts/backup.sh`, `scripts/restore.sh`, `scripts/update-account-balance-history.sql` | `docker compose build pg-backup` |

`scripts/build.sh` with no arguments builds all four, which is the safe default.
The failure mode worth knowing is the quiet one: a stale `finance-migrate` image
applies the seed and role SQL it was *built* with and reports success, so a seed
edit appears to have been applied when it has not.

Still bind-mounted, and therefore still live: `imports/`, `backups/` and
`importer/parsers/`. `postgres` has no mount but its data volume — database
creation moved into the `migrate` job under
[#225](https://github.com/aellington89/finance-stack/issues/225), so it needs a
`docker compose build migrate` like everything else in that table.

### Lint, typecheck and tests

After the gates pass, CI runs:

```sh
npm run lint
npm run typecheck          # next typegen, then tsc --noEmit over the whole app
npm run test:coverage      # all three projects; requires the Finances_Test database
```

`typecheck` is the step that reports type errors as type errors
([Issue #195](https://github.com/aellington89/finance-stack/issues/195)).
ESLint doesn't report them, and Vitest strips types without checking them.
`next build` checks the same files, but only in the `image` and `e2e` jobs,
after it compiles, and it stops at the first error. There a type error reads
as a failed Docker build or an E2E server that would not start. So when a
type-only Dependabot bump goes red, look at `ci` → `Typecheck` first, because
it lists every error. The script runs `next typegen`
before `tsc` because `tsconfig.json` includes `next-env.d.ts` and
`.next/types/`, and all of them are gitignored. Typegen generates them, so CI
checks the same program a dev machine does, including Next's check of every
route module's exports. It needs no build, database or env.

The importer is Python and sits outside Vitest, so it runs as its own step in
the same job — after the migrations and grants, because half the suite asserts
them (see [docs/testing.md](docs/testing.md#importer-tests)):

```sh
cd importer && pytest tests   # unit always; import_log tests need IMPORTER_DATABASE_URL
```

and, in a parallel `e2e` job:

```sh
npm run test:e2e           # Playwright; builds the app and drives it in Chromium
```

`test:coverage` rather than `test:unit` + `test:jsdom` + `test:integration`:
since Issue #142 the suite runs once, merged, and **fails if coverage drops
below the thresholds in `app/vitest.config.ts`**. Running the projects
separately would check the thresholds against the wrong denominator —
`lib/queries` and `lib/actions` are covered by the integration project, and
since [Issue #296](https://github.com/aellington89/finance-stack/issues/296) the
`.tsx` files under `components/` are covered by the jsdom one.

`test:e2e` is the money-path gate added by
[Issue #141](https://github.com/aellington89/finance-stack/issues/141): its main
Playwright spec signs in, creates an account, posts a transaction and asserts
the dashboard Net Worth KPI moved by exactly that amount, and a few more check
[what only a browser can show](docs/testing.md#the-exceptions). It is a
separate job because it needs a Next build and a browser the database gates have
no use for. It reports **no coverage** and is not meant to — `app/(app)/**` is
out of the vitest denominator precisely because this suite is what covers it.
First run locally needs `npx playwright install --with-deps chromium` (the
`--with-deps` half needs sudo).

See [docs/testing.md](docs/testing.md) for the unit/jsdom/integration split and
how to point integration tests at the right database,
[docs/testing.md#coverage](docs/testing.md#coverage) for the thresholds, what
the denominator includes, and how to raise them, and
[docs/testing.md#end-to-end-tests](docs/testing.md#end-to-end-tests) for the E2E
suite — including the one-line mutation that proves it can still fail.

**`no-console` is enforced** over `app/`, `lib/`, `components/` and `hooks/`
(Issue #129). Application code logs through `lib/log.ts`, which emits one line
of JSON per record; a bare `console.*` is unparseable downstream and carries no
route/action/user context. Use `log.info(...)`, `reportError(err, ctx)`, or —
inside a server action's catch block — `actionFailure(name, err, message)`.
`scripts/`, `tests/` and `e2e/` are exempt: console output *is* the interface of
a CLI like `check-changelog.ts`. Before adding a log call, read the redaction section
of [docs/observability.md](docs/observability.md) — drizzle puts every bound
query parameter in the error message, so logging a raw error leaks the row.

**`sql.raw` is banned** over the same four directories (Issue #179). It splices
its argument into the SQL text unescaped, which is the one way a value can
reach a query as syntax rather than as a parameter. Bind the value with
`${…}`, use `sql.identifier()` for an identifier, `valueList()` for an
`IN (…)` list, or build a static ``sql`` `` fragment — the rule has no
exceptions because every prior use had one of those equivalents. Note that
`date_trunc()`, `to_char()` and `generate_series()` all accept their unit,
format and step as bound parameters.

Adding a server action also means adding a row to the checklist in
[docs/input-validation.md](docs/input-validation.md) and to the registry in
`tests/integration/actions/validation-contract.test.ts` — the test parses that
table and asserts the two match the modules' exports, so an uncovered action
fails CI.

**Real credentials only ever live in `.env` and `app/.env.local`** (Issue #181).
Both are gitignored by a `.env*` glob and excluded from the Docker build
contexts; the committed templates carry `changeme` placeholders and nothing
else. Never put a working value in `.env.example`, `app/.env.local.example`,
`docker-compose.yml`, or a workflow — a CI-only value is fine, but name it as
one (`ci-app-pw`, `release-smoke-test-only-secret`) so the next reader does not
have to guess. Two gates enforce this: `tests/unit/ignore-coverage.test.ts`
asserts the ignore rules still cover every `.env*` variant, and
[`secret-scan.yml`](.github/workflows/secret-scan.yml) runs gitleaks over the
commits you push and over the full history weekly. The
[pre-commit hook](#pre-commit-hook) runs it first, before a secret can be pushed.
See [docs/secrets.md](docs/secrets.md).

## Dependabot PRs

[`.github/dependabot.yml`](.github/dependabot.yml) watches five ecosystems
weekly:

| Ecosystem | Watches |
| --- | --- |
| `npm` | `app/package.json` |
| `pip` | `importer/requirements.txt`, `importer/requirements-dev.txt` |
| `docker` | base images in `app/Dockerfile`, `importer/Dockerfile`, `scripts/Dockerfile` (one entry per directory) |
| `docker-compose` | service images in `docker-compose.yml`; make the same bump in `deploy/compose.yml` by hand |
| `github-actions` | workflow actions (SHA pins) |

Two things to know when reviewing these:

- **They open against `master`, titled `Upgrade: bump …`,** and labeled
  `dependencies` and `type: upgrade`. The PR standards check leaves Dependabot's
  own title and body alone. None is merged automatically: all gates must be
  green, and a bump that ships needs a `CHANGELOG.md` entry, under
  `### Dependencies` unless an operator would notice it
  ([docs/releases.md](docs/releases.md#choosing-the-bump)).
- **Actions are pinned by commit SHA, not tag.** Dependabot rewrites the SHA and
  its trailing `# vX.Y.Z` comment together. Never "simplify" a pin back to a
  mutable tag: on 19 March 2026 an attacker force-pushed malware over
  `aquasecurity/trivy-action`'s existing tags, which is precisely the action this
  repo's image scan depends on. The SHA is the thing that makes that survivable.

Bumping `postgres` in `docker-compose.yml` also needs a manual bump of the
`postgres:` service image in `.github/workflows/ci.yml` and
`backup-smoke.yml` — Dependabot does not read workflow service containers — and
of `scripts/Dockerfile`, which it *does* read, but as a separate ecosystem, so it
arrives as its own PR rather than grouped with the compose bump. Merge them
together: `pg_dump` refuses to dump a server newer than itself, so a
`finance-backup` image left a major behind stops producing backups.

Since [#226](https://github.com/aellington89/finance-stack/issues/226) a `docker`
base bump changes a **published** artifact rather than only a local one, and all
four images are gated by their own Trivy scan — so these PRs are both the usual
way a base-image CVE gets cleared and the thing that has to be green before the
next tag ships that base to a deployment host.

## Changelog entries (day-to-day)

Every PR that ships user-visible changes should add a bullet under
`## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) — in the appropriate
subsection (`Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`,
`Dependencies`, or `Internal`) — with an issue link. The section decides the
next version ([docs/releases.md](docs/releases.md#choosing-the-bump)):

```markdown
## [Unreleased]

### Added
- Short description of the change ([Issue #N](https://github.com/aellington89/finance-stack/issues/N))
```

Format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

**If your PR ships a migration**, also set or escalate the `**Migration:**` marker
on `## [Unreleased]` — `none` → `backward-compatible` → `breaking`, and never
downgrade it. The marker describes the release as a whole, not the last PR to
touch it, so a `breaking` already declared by an earlier PR stays `breaking`.
`[Unreleased]` may carry no marker at all until something needs one, but once it
does the value must be one of the three or the gate fails. Escalating to
`breaking` also commits the release to a **major** version: start your entry
`**Breaking:**` and say what operators must do, because the version is computed
from the entries, not the marker, and the gate fails a `breaking` marker that has
no such entry.

## Schema changes

Edit `app/drizzle/schema.ts`, generate a migration, and commit both in one PR, and
set or escalate the `**Migration:**` marker on `## [Unreleased]` to cover it. The
full procedure — including FK changes in `relations.ts`, reviewing generated SQL,
and adopting migrations on an existing database — is in
[docs/schema-changes.md](docs/schema-changes.md).

## Releases

Releasing closes the `CHANGELOG.md` section, bumps the version, and pushes an
annotated `vX.Y.Z` git tag. **Pushing that tag is the release** — it fires
[`.github/workflows/release.yml`](.github/workflows/release.yml), which runs the
version/tag-consistency gate, builds all four stamped images, boots the full
stack and verifies it, **then** pushes the images to GHCR and publishes the
GitHub Release.

**The ordering is the feature** ([#226](https://github.com/aellington89/finance-stack/issues/226)):
build → boot → verify → push. The login and push steps carry no `if:`, so a
failed verification skips them — an image that fails its own smoke test never
reaches the registry. Each tag publishes four packages, at `:X.Y.Z` and at the
full 40-char commit SHA:

```
ghcr.io/aellington89/finance-app        ghcr.io/aellington89/finance-importer
ghcr.io/aellington89/finance-migrate    ghcr.io/aellington89/finance-backup
```

The `:<sha>` tag is the same value `/api/health` reports as `build.gitSha`, so a
running container traces back to the health response that cleared it. The
packages are public — pulls on a deployment host need no authentication. Full
detail, including the one-time visibility step on first publish, is in
[docs/releases.md](docs/releases.md#published-images).

**Brief sequence** (full steps and tagging rules are in
[docs/releases.md](docs/releases.md#release-procedure)), on a `release/vX.Y.Z`
branch with a `Release: vX.Y.Z` pull request; `/release` does steps 1 to 3:

1. **Derive the version.** Check that every PR since the last tag has its entry,
   in the right section, under `## [Unreleased]`. Then, from the repository root:

   ```sh
   node scripts/dev-process/release.mjs next
   ```

   It prints the next version and every reason for the bump. See
   [docs/releases.md](docs/releases.md#choosing-the-bump).

2. **Close the changelog section.** `node scripts/dev-process/release.mjs prepare`
   (or `prepare X.Y.Z` to override) moves `## [Unreleased]` under a new
   `## [X.Y.Z] - YYYY-MM-DD` heading and updates the reference links. Make sure
   the closed section declares its `**Migration:** none | backward-compatible |
   breaking` marker directly under the heading — the changelog gate requires it.

3. **Bump the version.** `cd app && npm version X.Y.Z --no-git-tag-version` —
   this keeps `package-lock.json` in step, which editing `app/package.json` by
   hand does not. The tag is created separately, in step 4.

4. **Merge, then tag and push** (annotated), once the squash-merged release
   commit is on `master`:

   ```sh
   git tag -a vX.Y.Z -m "vX.Y.Z — <one-line summary>"
   git push origin vX.Y.Z
   ```

   `release.yml` takes it from here: it runs the changelog gate and
   `release.mjs verify`, then publishes the Release. Watch the run; if a gate
   rejects the tag, nothing is published and the tag can be deleted and
   re-pushed.

See [docs/releases.md](docs/releases.md) for the complete procedure, tagging
rules (`vX.Y.Z` — annotated, `v` prefix, no stray dots), and the local-fallback
`awk` snippet for slicing the release body out of `CHANGELOG.md` by hand if the
workflow is unavailable.
