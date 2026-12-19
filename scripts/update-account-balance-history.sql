-- ============================================
-- Rebuilds account_balance_history for every account: the repair tool, run by
-- `docker compose --profile init run --rm init-script`, which reads this file
-- from the finance-backup image (/scripts).
--
-- The rebuild itself is the procedure rebuild_all_account_balances(), from
-- migration 0014 (app/drizzle/migrations/0014_add_rebuild_account_balance.sql;
-- ADR 0010). It rebuilds one account at a time, in ascending id order, through
-- rebuild_account_balance(), the function the app's saves call. Each account
-- takes its rebuild lock and commits before the next (#465), so it is safe to
-- run while the app is up, and a save waits at most for one account.
--
-- init-db/seeds/rebuild-balance-history.sql makes the same call for the
-- Finances_Test seed.
--
-- The procedure COMMITs, so the CALL must run outside a transaction block:
-- `psql -f` runs in autocommit, but `psql -1` (single transaction) fails it.
-- ON_ERROR_STOP makes a failed CALL a non-zero exit, which psql -f otherwise
-- reports as success.
-- ============================================

\set ON_ERROR_STOP on

CALL rebuild_all_account_balances();
