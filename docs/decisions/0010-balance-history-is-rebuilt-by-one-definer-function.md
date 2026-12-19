# 0010. Balance history is rebuilt by one definer function that every writer calls

Date: 2026-12-18 · Status: Proposed · Issue: #394

## Context

Every balance the app shows reads `account_balance_history`, which is derived from `transactions`.
Until [Issue #394](https://github.com/aellington89/finance-stack/issues/394), only the app rebuilt
it, and only for the accounts it wrote. The importer, which may only append to `transactions` and
`import_log` ([0002](0002-each-service-connects-as-its-own-least-privilege-role.md)), couldn't
rebuild it at all, so imported rows reached no balance until someone ran `init-script` by hand.
The rebuild SQL existed three times: the app's per-account statement, the full-rebuild script, and
the seed's copy of it. The full rebuild also skipped the per-account lock
([0006](0006-balance-rebuilds-lock-each-account-in-id-order.md), #465). This record extends 0006,
which stays as it was written.

## Decision

- **One function, `rebuild_account_balance(integer)`,** holds the rebuild, in migration
  [`0014`](../../app/drizzle/migrations/0014_add_rebuild_account_balance.sql). It's
  `SECURITY DEFINER`, owned by the table owner, with `search_path` pinned (`pg_temp` last) and
  `lock_timeout` set to 15 seconds. It takes the account's advisory lock (`463001`, the account id),
  deletes the account's history, and inserts what its transactions derive.
- **Every writer calls it:** the app, through `rebuildAccountBalance`, which takes the lock first
  for its typed timeout error; the importer, for each account a file touched, before the commit that
  records the file; and the full rebuild, through `rebuild_all_account_balances()`, a procedure
  that commits after each account, in ascending id order.
- **`EXECUTE` goes to `finance_app` and `finance_importer` only.** `PUBLIC` holds none, and the
  procedure is the owner's alone.

## Consequences

- An import and its balances commit or roll back together, and nothing has to be run after an import.
- `finance_importer` can cause writes to `account_balance_history`, but can't choose their values.
  Each one is a recompute from `transactions`, so the role still can only ever add rows. Any change
  to the function is reviewed as a change to the importer's privileges.
- A compromised importer could hold an account's rebuild lock, and make app saves to that account
  fail after 15 seconds. It can already insert bogus transactions, which is worse.
- Every rebuild serializes per account, the full rebuild included. A save waits at most one
  account's rebuild.
- The SQL lives in a migration, so changing the rebuild means a new migration with
  `CREATE OR REPLACE FUNCTION`, not an edit to a `.ts` or `.sql` file.
- The procedure can't pin `search_path` the way the function does: Postgres refuses `COMMIT` in a
  procedure with a `SET` clause or `SECURITY DEFINER`. It qualifies what it names instead.
- A new function in `public` gets `PUBLIC` `EXECUTE` unless its migration revokes it.
  `02-grants.sql` converges routine privileges, and the gate checks these two routines.

## Alternatives considered

- **Grant `finance_importer` `INSERT` and `UPDATE` on `account_balance_history`.** Simplest, but
  the role could then write any balance it liked, which breaks its append-only guarantee.
- **A trigger on `transactions`.** A row trigger rebuilds once per inserted row, and a statement
  trigger with transition tables moves a whole-history rebuild into every app write, which already
  rebuilds explicitly.
- **A periodic full rebuild.** Balances are wrong for up to an interval, and every tick does work
  whether or not anything changed.
- **Keep the SQL in the app and have the importer call an HTTP endpoint.** It adds a network path
  and a credential between two services that share a database, for a computation the database can
  do itself.
