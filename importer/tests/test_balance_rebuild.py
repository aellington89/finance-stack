"""
Integration tests for the balance rebuild an import runs (issue #394).

An import used to reach no balance until someone ran `init-script` by hand,
because finance_importer can't write account_balance_history. It now calls
rebuild_account_balance(), a SECURITY DEFINER function, for every account a
file touched, inside the file's own transaction. These tests run process_file()
as finance_importer, so they also prove the EXECUTE grant in 02-grants.sql was
applied, and read the history as the admin connection, since the importer can't.

Each test works on two accounts of its own, created and removed by the admin
connection, so the seeded Finances_Test accounts are never touched. Skipped
unless both IMPORTER_DATABASE_URL and ADMIN_DATABASE_URL are set, as CI's `ci`
job sets them.
"""

import os
import uuid

import psycopg2
import pytest

import poll

IMPORTER_URL = os.environ.get("IMPORTER_DATABASE_URL")
ADMIN_URL = os.environ.get("ADMIN_DATABASE_URL")

pytestmark = pytest.mark.skipif(
    not (IMPORTER_URL and ADMIN_URL),
    reason="IMPORTER_DATABASE_URL and ADMIN_DATABASE_URL are not both set",
)

# The rebuild's advisory lock namespace: REBUILD_LOCK_NAMESPACE in
# app/lib/queries/rebuild-balance.ts, and the first argument of
# pg_advisory_xact_lock() in rebuild_account_balance() (migration 0014).
REBUILD_LOCK_NAMESPACE = 463001

HISTORY = (
    "SELECT account_id, balance_date, daily_balance, cumulative_balance "
    "FROM account_balance_history WHERE account_id = ANY(%s) "
    "ORDER BY account_id, balance_date"
)

INSERT_TXN = (
    "INSERT INTO transactions (transaction_description, transaction_date, "
    "account_id, amount, related_account_id, transaction_type_id, "
    "transaction_category_id) "
    "VALUES (%s, CURRENT_DATE - %s, %s, %s, %s, "
    "(SELECT min(transaction_type_id) FROM transaction_types), "
    "(SELECT min(transaction_category_id) FROM transaction_categories))"
)


def admin_connect():
    connection = psycopg2.connect(ADMIN_URL)
    connection.autocommit = True
    return connection


@pytest.fixture
def importer():
    """A finance_importer connection, as poll.connect() opens one."""
    connection = psycopg2.connect(IMPORTER_URL)
    connection.autocommit = False
    yield connection
    connection.rollback()
    connection.close()


@pytest.fixture
def accounts():
    """
    Two throwaway accounts, (a, b), and the list of sha256s a test imports.

    a has a transaction and a rebuild committed, so it starts with history a
    leaked rebuild would change. b has a transaction committed with no rebuild,
    so its history is stale before the import: it matches a fresh rebuild
    afterwards only if the import rebuilt b too.
    """
    admin = admin_connect()
    tag = uuid.uuid4().hex[:12]
    ids = []
    shas = []
    try:
        with admin.cursor() as cur:
            for side in ("a", "b"):
                cur.execute(
                    "INSERT INTO accounts (account_name, account_type_id) "
                    "VALUES (%s, (SELECT min(account_type_id) FROM account_types)) "
                    "RETURNING account_id",
                    (f"import-rebuild-{side}-{tag}",),
                )
                ids.append(cur.fetchone()[0])
            cur.execute(INSERT_TXN, ("import-rebuild-setup", 8, ids[0], "400.00", None))
            cur.execute("SELECT rebuild_account_balance(%s)", (ids[0],))
            cur.execute(INSERT_TXN, ("import-rebuild-setup", 6, ids[1], "250.00", None))
        yield ids[0], ids[1], shas
    finally:
        with admin.cursor() as cur:
            cur.execute(
                "DELETE FROM transactions "
                "WHERE account_id = ANY(%s) OR related_account_id = ANY(%s)",
                (ids, ids),
            )
            cur.execute("DELETE FROM account_balance_history WHERE account_id = ANY(%s)", (ids,))
            cur.execute("DELETE FROM accounts WHERE account_id = ANY(%s)", (ids,))
            if shas:
                cur.execute("DELETE FROM import_log WHERE sha256 = ANY(%s)", (shas,))
        admin.close()


def history(ids):
    """The accounts' committed balance history, read as the admin connection."""
    admin = admin_connect()
    try:
        with admin.cursor() as cur:
            cur.execute(HISTORY, (list(ids),))
            return cur.fetchall()
    finally:
        admin.close()


def fresh_rebuild(ids):
    """What a rebuild from the accounts' transactions gives, rolled back after."""
    admin = psycopg2.connect(ADMIN_URL)
    try:
        with admin.cursor() as cur:
            for account_id in sorted(ids):
                cur.execute("SELECT rebuild_account_balance(%s)", (account_id,))
            cur.execute(HISTORY, (list(ids),))
            return cur.fetchall()
    finally:
        admin.rollback()
        admin.close()


def count_rows(description):
    admin = admin_connect()
    try:
        with admin.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM transactions WHERE transaction_description = %s",
                (description,),
            )
            return cur.fetchone()[0]
    finally:
        admin.close()


class InsertingParser:
    """A parser that inserts the given (days_ago, account, amount, related) rows."""

    def __init__(self, description, rows, error=None):
        self.description = description
        self.rows = rows
        self.error = error

    def process(self, filepath, conn, lookup_maps):
        with conn.cursor() as cur:
            for days_ago, account_id, amount, related in self.rows:
                cur.execute(INSERT_TXN, (self.description, days_ago, account_id, amount, related))
        if self.error is not None:
            raise self.error
        return len(self.rows)


def drop(tmp_path, shas):
    """A file with content no other run shares, and its sha256 noted for cleanup."""
    folder = tmp_path / "rebuild-test"
    folder.mkdir(exist_ok=True)
    name = f"{uuid.uuid4().hex}.pdf"
    (folder / name).write_text(name)
    shas.append(poll.sha256_file(str(folder / name)))
    return str(folder), name


def run(importer, parser, folder, name):
    return poll.process_file(importer, parser, {}, "rebuild-test", folder, name, False)


def test_an_import_rebuilds_every_account_it_touched(importer, accounts, tmp_path):
    a, b, shas = accounts
    description = f"import-rebuild-{uuid.uuid4().hex[:8]}"
    parser = InsertingParser(
        description,
        [(5, a, "100.00", None), (5, a, "-20.00", None), (2, a, "-30.00", b)],
    )
    folder, name = drop(tmp_path, shas)

    assert run(importer, parser, folder, name) == "imported"

    after = history([a, b])
    assert after, "the import left no balance history for either account"
    assert after == fresh_rebuild([a, b])
    assert {row[0] for row in after} == {a, b}


def test_a_failed_import_keeps_neither_its_rows_nor_their_balances(
    importer, accounts, tmp_path
):
    a, _b, shas = accounts
    description = f"import-rebuild-{uuid.uuid4().hex[:8]}"
    # The parser raises before any rebuild runs, so this shows the rows and the
    # history roll back together. A rebuild that itself fails is covered by
    # test_poll.py::test_any_other_rebuild_failure_quarantines_the_file.
    parser = InsertingParser(description, [(3, a, "75.00", None)], ValueError("unmatched field"))
    folder, name = drop(tmp_path, shas)
    before = history([a])
    assert before, "account a has no history to compare against"

    assert run(importer, parser, folder, name) == "failed"

    assert history([a]) == before
    assert count_rows(description) == 0
    assert poll.lookup_import(importer, shas[-1])[0] == "failed"


def test_a_busy_rebuild_lock_skips_the_file_until_the_next_poll(
    importer, accounts, tmp_path
):
    # Waits out the function's own 15-second lock_timeout. It can't be
    # shortened here: an uncommitted ALTER FUNCTION is invisible to the
    # importer's session, and a committed one would outlive a killed run.
    a, _b, shas = accounts
    description = f"import-rebuild-{uuid.uuid4().hex[:8]}"
    parser = InsertingParser(description, [(3, a, "75.00", None)])
    folder, name = drop(tmp_path, shas)
    before = history([a])
    assert before, "account a has no history to compare against"

    holder = psycopg2.connect(ADMIN_URL)
    try:
        with holder.cursor() as cur:
            cur.execute("SELECT pg_advisory_xact_lock(%s, %s)", (REBUILD_LOCK_NAMESPACE, a))
        assert run(importer, parser, folder, name) == "skipped"
    finally:
        holder.rollback()
        holder.close()

    assert poll.lookup_import(importer, shas[-1]) is None
    assert count_rows(description) == 0
    assert history([a]) == before

    assert run(importer, parser, folder, name) == "imported"
    assert count_rows(description) == 1
    assert history([a]) == fresh_rebuild([a])
