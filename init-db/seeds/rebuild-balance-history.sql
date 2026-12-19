-- ============================================
-- Rebuilds Finances_Test's account_balance_history after the mock data is
-- seeded. The migrate job applies it from /seeds (app/scripts/migrate-and-seed.sh),
-- and CI's seed steps run it the same way.
--
-- The rebuild itself is the procedure rebuild_all_account_balances(), from
-- migration 0014 (app/drizzle/migrations/0014_add_rebuild_account_balance.sql;
-- ADR 0010), so it needs the migrations applied first. It rebuilds every
-- account through rebuild_account_balance(), the function the app's saves call,
-- committing after each account.
--
-- scripts/update-account-balance-history.sql makes the same call for
-- init-script, from a different image, which is why both files exist.
--
-- The procedure COMMITs, so the CALL must run outside a transaction block:
-- `psql -f` runs in autocommit, but `psql -1` (single transaction) fails it.
-- ON_ERROR_STOP makes a failed CALL a non-zero exit, which psql -f otherwise
-- reports as success.
-- ============================================

\set ON_ERROR_STOP on

CALL rebuild_all_account_balances();
