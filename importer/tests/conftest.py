"""
Shared fixtures for the importer suite (issue #124).

`importer/` is not a package — poll.py runs as a top-level script inside the
image (`CMD ["python", "poll.py"]`) — so the suite puts its parent directory on
sys.path rather than importing through a package path that does not exist in
production.

The real parser (`importer/parsers/paystubs.py`) cannot be used as a fixture:
`importer/parsers/` is gitignored and user-specific, so it is absent in CI and
on any fresh clone. Everything here therefore runs against FakeParser.
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class FakeCursor:
    """Records the verb of every statement so ordering can be asserted."""

    def __init__(self, conn):
        self.conn = conn
        # The answer to the statement just run, when it is one of the balance
        # rebuild's own queries (issue #394). Those are answered from FakeConn's
        # rebuild settings rather than from fetchone_result or the fetchall
        # queue, so a test about something else never has to account for them.
        self.answer = None

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False

    def execute(self, sql, params=None):
        self.conn.calls.append(("execute", sql.strip().split()[0].upper()))
        self.conn.executed.append((sql, params))
        self.answer = None
        if "MAX(transaction_id)" in sql:
            self.answer = [(self.conn.max_transaction_id,)]
        elif "related_account_id" in sql:
            self.answer = [(account_id,) for account_id in self.conn.touched_accounts]
        elif "rebuild_account_balance" in sql and self.conn.rebuild_error is not None:
            raise self.conn.rebuild_error

    def fetchone(self):
        if self.answer is not None:
            return self.answer[0]
        return self.conn.fetchone_result

    def fetchall(self):
        if self.answer is not None:
            return self.answer
        # A queue when one is supplied, so load_lookup_maps() — which runs three
        # SELECTs of different shapes against one cursor — can be handed a
        # different result set per statement. Falls back to the single result,
        # which is what every test that does not care about map contents uses.
        if self.conn.fetchall_results is not None:
            if not self.conn.fetchall_results:
                return []
            return self.conn.fetchall_results.pop(0)
        return self.conn.fetchall_result


class FakeConn:
    """
    A psycopg2 connection stand-in that records the sequence of calls made
    against it. The call log is what lets the suite assert that the rollback
    precedes the failure record rather than merely that both happened.

    The last three arguments answer the balance rebuild (issue #394):
    `touched_accounts` are the ids the import's rows name, `max_transaction_id`
    is the id read before the parser runs, and `rebuild_error` is raised by
    every call to rebuild_account_balance().
    """

    def __init__(
        self,
        fetchone_result=None,
        fetchall_result=None,
        fetchall_results=None,
        touched_accounts=(),
        max_transaction_id=0,
        rebuild_error=None,
    ):
        self.closed = 0
        self.calls = []
        self.executed = []
        self.fetchone_result = fetchone_result
        self.fetchall_result = fetchall_result or []
        # Consumed one statement at a time when set — see FakeCursor.fetchall.
        self.fetchall_results = fetchall_results
        self.touched_accounts = touched_accounts
        self.max_transaction_id = max_transaction_id
        self.rebuild_error = rebuild_error

    def note(self, label):
        """Record a non-SQL event so it can be ordered against the statements."""
        self.calls.append((label, None))

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.calls.append(("commit", None))

    def rollback(self):
        self.calls.append(("rollback", None))

    def close(self):
        self.closed = 1

    @property
    def rebuilds(self):
        """The account ids rebuild_account_balance() was called with, in order."""
        return [
            params[0]
            for sql, params in self.executed
            if "rebuild_account_balance" in sql
        ]

    @property
    def verbs(self):
        """The call log flattened to a list of verbs, for order assertions."""
        return [name if arg is None else arg for name, arg in self.calls]


class FakeParser:
    """
    Stands in for a module in parsers/. `behaviour` maps a filename to either an
    exception instance to raise or the value process() should return.

    `required_lookups` stands in for the module-level REQUIRED_LOOKUPS a parser
    may declare (issue #273). It is only set when given, so the default parser
    has no such attribute at all — which is the case the dispatcher must leave
    alone.
    """

    def __init__(self, behaviour=None, default=None, required_lookups=None):
        self.behaviour = behaviour or {}
        self.default = default
        self.seen = []
        if required_lookups is not None:
            self.REQUIRED_LOOKUPS = required_lookups

    def process(self, filepath, conn, lookup_maps):
        name = os.path.basename(filepath)
        self.seen.append(name)
        outcome = self.behaviour.get(name, self.default)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


def lookup_query_results(accounts=(), categories=(), types=()):
    """
    Result sets for the three SELECTs load_lookup_maps() issues, in order.

    `accounts` rows are (id, name, account_identifier, closed_date); the other
    two are (id, name). Pass as FakeConn(fetchall_results=...).
    """
    return [list(accounts), list(categories), list(types)]


@pytest.fixture
def drop_folder(tmp_path):
    """
    Builds an /input stand-in and returns its path.

    Each file's content defaults to its own name, so distinct names hash
    distinctly — pass an explicit mapping when a test needs two names to share
    one sha256.
    """

    def _make(*names, subdir="paystubs", **contents):
        target = tmp_path / subdir
        target.mkdir(exist_ok=True)
        for name in names:
            (target / name).write_text(name)
        for name, body in contents.items():
            (target / name).write_text(body)
        return str(tmp_path)

    return _make
