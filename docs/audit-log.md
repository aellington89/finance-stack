# Audit log

Every insert, update and delete on the financial and lookup tables is recorded in
`audit_log` with the actor who made it and the full row state before and after.
Added in [Issue #180](https://github.com/aellington89/finance-stack/issues/180).

## Why triggers rather than application code

Decision record: [0003](decisions/0003-database-triggers-write-the-audit-log.md), the decision this section explains.

The obvious implementation is to write an audit row from each server action in
`app/lib/actions/`. This does not, because:

- **The app is not the only writer.** The Python importer
  ([`importer/poll.py`](../importer/poll.py)) inserts into `transactions`
  directly as `finance_importer`, and an operator can always reach `psql`.
  Application-side logging would be blind to exactly the writes that are hardest
  to explain after the fact.
- **The app should not be able to write the log.** `audit_row_change()` is
  `SECURITY DEFINER` and owned by `POSTGRES_USER`, so it inserts with the
  owner's rights. `finance_app` holds `SELECT` on `audit_log` and nothing else
  ([`init-db/roles/02-grants.sql`](../init-db/roles/02-grants.sql)). An
  application-level compromise can cause audit rows but can neither forge one
  nor delete one covering its tracks.
- **`to_jsonb(OLD)` / `to_jsonb(NEW)` capture every column** without per-action
  maintenance. Hand-written audit writes need an extra `SELECT` per mutation and
  go stale the moment a column is added.

The cost is that the app must name the actor out-of-band, which is what the next
section is about.

## How the actor gets recorded

The trigger reads two transaction-local settings:

| Setting | Value |
|---|---|
| `app.actor_user_id` | the signed-in user's `users.user_id` |
| `app.actor_label` | their username |

They are set by `auditedTransaction()` in
[`app/lib/db/audited.ts`](../app/lib/db/audited.ts), and every mutating server
action goes through it:

```ts
await auditedTransaction(async (tx) => {
  await tx.insert(transactions).values({ ... });
});
```

The only other code that sets them is the recurring-transaction scheduler's
`systemTransaction()` (in the table below).

Two consequences worth knowing:

1. **`set_config(..., true)` is transaction-local, and that matters.** `db` is a
   shared `pg.Pool`, so a session-scoped setting would outlive the request on
   that pooled connection and mis-attribute the next user's writes. It is also
   why writes must be inside an explicit transaction — a bare `db.update(...)`
   runs in an implicit one, leaving nowhere safe to put the actor.
2. **Nothing is unattributed.** A write with no settings present — the importer,
   `psql`, a restore script — still produces an audit row, attributed to its
   database role via `current_user` with `actor_source = 'database'`.

| `actor_source` | `actor_user_id` | `actor_label` | Who |
|---|---|---|---|
| `app` | the user's uuid | their username | a signed-in user through the UI |
| `database` | `NULL` | `finance_importer` | the importer |
| `database` | `NULL` | `recurring-schedule` | the recurring-transaction scheduler (Issue #135). It sets the label and an empty user id, through `systemTransaction()` in [`lib/db/system-transaction.ts`](../app/lib/db/system-transaction.ts), because `auditedTransaction()` needs a request to read the session from |
| `database` | `NULL` | `postgres` | an operator in `psql`, a migration, a restore |

`actor_user_id` has **no foreign key** to `users`: the log has to survive the
deletion of the user it names, which is what `actor_label` preserves.

## What is covered

Audited: `transactions`, `accounts`, `transaction_categories`,
`transaction_types`, `account_types`, `account_type_categories`,
`balance_transfers` (Issue #417, migration 0010). An unlinked fee shows up as
an `UPDATE` of `fee_transaction_id` to `NULL`, attributed to whoever deleted
the fee transaction: `ON DELETE SET NULL` is a row update, so the trigger fires
for it.

`recurring_transactions` (Issue #135, migration 0011) is audited too. A row a
template adds carries the template and its scheduled date in its INSERT
`after_data` (`recurring_transaction_id`, `recurring_occurrence_date`). Rows
the hourly scheduler adds are attributed to `recurring-schedule`, as
are the template's own `next_run_date` advance and an automatic pause on a
closed account. Saving a template adds whatever is already due in the same
transaction, so those rows, like the template's own insert, update and delete,
are attributed to the person saving.

`budget_caps` (Issue #542, migration 0012) is audited too, a row a category
delete cascades to included: `ON DELETE CASCADE` deletes row by row, so the
trigger fires for each, attributed to whoever deleted the category. Adding,
editing or stopping a budget writes at most one row change, attributed to the
person saving, and an edit that changes nothing writes none.

`budget_totals` (Issue #554, migration 0013), the monthly total's changes, is
audited the same way, by its own trigger. Setting, editing or stopping the
total writes at most one row change, attributed to the person saving, and an
edit that changes nothing writes none.

`account_terms` (Issue #597, migration 0015), each change to a liability
account's APR and credit limit, is audited by its own trigger, a row an
account delete cascades to included, attributed to whoever deleted the
account. Adding, editing or deleting a change writes one row, attributed to
the person saving, and an edit that changes nothing writes none.

Two deliberate exclusions:

- **`account_balance_history`** is derived, not entered. `rebuildAccountBalance()`
  rewrites an account's entire history on every transaction write, so a trigger
  there would generate hundreds of rows per edit and bury the real signal. The
  history is reproducible from `transactions`, which *is* audited.
- **`users`** has no application write path at all — `02-grants.sql` revokes
  INSERT/UPDATE/DELETE from `finance_app`, and the only writer is
  `npm run auth:create-user`, which connects as `POSTGRES_USER`. Auditing it
  would also mean deciding what to do about `password_hash`.

Both exclusions are pinned by tests in
[`app/tests/integration/actions/audit.test.ts`](../app/tests/integration/actions/audit.test.ts),
so adding a trigger later is a deliberate act rather than an accident.

`import_log` has no trigger either. It's already a log: the importer adds a row
for each file it attempts, and its role can't change or delete one.
`finance_app`'s grants would let it, but no app code writes the table.

## Schema

| Column | Notes |
|---|---|
| `audit_id` | `bigint`, identity |
| `occurred_at` | `timestamptz`, defaults to `now()` |
| `actor_user_id` | `uuid`, null for non-app writers |
| `actor_label` | username, or the database role |
| `actor_source` | `app` or `database` |
| `action` | `INSERT`, `UPDATE` or `DELETE` |
| `table_name` | the audited table |
| `row_pk` | primary-key value(s), `\|`-joined for composite keys |
| `before_data` | full row as `jsonb`; null on INSERT |
| `after_data` | full row as `jsonb`; null on DELETE |
| `changed_columns` | `text[]`, populated on UPDATE only |

Indexed on `(table_name, row_pk, occurred_at)` for row history and on
`(occurred_at)` for recent activity. Both are ascending — a btree serves
`ORDER BY ... DESC` by scanning backwards.

## Reading the log

`v_audit_log` is the read surface and is the only audit object granted to
`finance_bi`, so the log is browsable in Metabase alongside the other three
views (see [Roles & privileges](database.md#roles--privileges)).

The full history of one transaction, newest first:

```sql
SELECT occurred_at, actor_label, actor_source, action, changed_columns
FROM v_audit_log
WHERE table_name = 'transactions' AND row_pk = '1234'
ORDER BY occurred_at DESC;
```

What changed in the last 7 days, and who did it:

```sql
SELECT occurred_at, actor_label, action, table_name, row_pk, changed_columns
FROM v_audit_log
WHERE occurred_at > now() - interval '7 days'
ORDER BY occurred_at DESC;
```

Every edit that moved an amount, with the old and new values:

```sql
SELECT occurred_at, actor_label, row_pk,
       before_data ->> 'amount' AS was,
       after_data  ->> 'amount' AS now
FROM v_audit_log
WHERE table_name = 'transactions'
  AND action = 'UPDATE'
  AND 'amount' = ANY (changed_columns)
ORDER BY occurred_at DESC;
```

Every copy made of one transaction with the Transactions page's **Duplicate**
button ([Issue #241](https://github.com/aellington89/finance-stack/issues/241)).
`duplicateTransaction()` records the source in
`transactions.duplicated_from_transaction_id`, and the trigger captures that
like any other column, so the link sits in the copy's INSERT row and needed no
change to `audit_row_change()`:

```sql
SELECT occurred_at, actor_label, row_pk AS copy_id
FROM v_audit_log
WHERE table_name = 'transactions'
  AND action = 'INSERT'
  AND after_data ->> 'duplicated_from_transaction_id' = '1234'
ORDER BY occurred_at DESC;
```

The column has no foreign key, for the same reason `actor_user_id` has none: a
copy's provenance outlives its source. The value can therefore name a
transaction that has since been deleted. That row's history is still here under
its `row_pk`.

Every row one recurring template added
([Issue #135](https://github.com/aellington89/finance-stack/issues/135)), and
who added it: `recurring-schedule` for the scheduler, or the person who saved
the template:

```sql
SELECT occurred_at, actor_label, row_pk AS transaction_id,
       after_data ->> 'recurring_occurrence_date' AS scheduled_for
FROM v_audit_log
WHERE table_name = 'transactions'
  AND action = 'INSERT'
  AND after_data ->> 'recurring_transaction_id' = '4'
ORDER BY scheduled_for;
```

As with copies, the link has no foreign key, so it can name a template that has
since been deleted; the template's own history stays here under its `row_pk` in
`recurring_transactions`.

Anything not done by a signed-in user:

```sql
SELECT occurred_at, actor_label, action, table_name, row_pk
FROM v_audit_log
WHERE actor_source = 'database'
ORDER BY occurred_at DESC;
```

## Retention

**The log is kept indefinitely and nothing prunes it automatically.** At this
stack's write volume the table stays small for years, and "who changed what" is
most valuable precisely when it is old — so there is no scheduled deletion to
misconfigure and no silent data loss.

It is included in the `Finances` dump taken by the `pg-backup` service (see
[Backups](backups.md)), so it does grow backup size over time. If that ever
becomes a problem, prune by hand as `POSTGRES_USER` — no service role can:

```bash
docker exec -i postgres psql -U postgres -d Finances \
  -c "DELETE FROM audit_log WHERE occurred_at < now() - interval '24 months';"
```

Take a backup first. This is irreversible and, by design, itself unaudited.

## Changing what is audited

Adding a table to the audit set takes three coordinated edits — the role gate
will fail the build if you do the first without the others:

1. A new migration (`npm run db:generate`, then hand-append the trigger — see
   [Schema changes](schema-changes.md)) adding
   `CREATE TRIGGER ... EXECUTE FUNCTION audit_row_change('<pk_column>')`.
   `TG_ARGV[0]` is the comma-separated primary-key column list.
2. Nothing in [`02-grants.sql`](../init-db/roles/02-grants.sql) — the
   `SECURITY DEFINER` function needs no privilege on the audited table. Only a
   new *view* needs a grant.
3. A test in `audit.test.ts` proving the rows appear with an actor.

Note that migration `0004_add_audit_log.sql` has been applied, so the trigger
function is now immutable: ship changes to it as a new migration with
`CREATE OR REPLACE FUNCTION`, never by editing `0004`.
