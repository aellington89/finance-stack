-- ==============================================================
-- Hand-written (Issue #394): Drizzle doesn't model functions or procedures, so
-- `db:generate --custom` produced an empty file and a snapshot identical to
-- 0013's. No table changes.
--
-- rebuild_account_balance(integer) is the one copy of the balance-history
-- rebuild. Every writer calls it: the app (rebuildAccountBalance in
-- app/lib/queries/rebuild-balance.ts), the importer inside each file's
-- transaction, and the full rebuild below. ADR 0010 records why.
--
-- Design notes:
--
--   SECURITY DEFINER, owned by the table owner (POSTGRES_USER, which runs this
--   migration), as audit_row_change() is in 0004. A caller needs EXECUTE and no
--   privilege on account_balance_history, so finance_importer can ask for a
--   recompute derived wholly from `transactions` without being able to write a
--   balance of its own choosing. The function takes only an integer and runs no
--   dynamic SQL. search_path is pinned with pg_temp last, so a caller's
--   temporary table can't shadow a table here, and every table is qualified
--   anyway.
--
--   The lock comes first, as a statement of its own: it's the per-account lock
--   lockAccountBalance() takes (ADR 0006), `pg_advisory_xact_lock(463001,
--   account_id)`, where 463001 is REBUILD_LOCK_NAMESPACE. A VOLATILE PL/pgSQL
--   function takes a fresh snapshot per statement under READ COMMITTED, so the
--   statements after the lock see every rebuild that committed while it waited.
--   lock_timeout is the app's REBUILD_LOCK_TIMEOUT. A SET clause replaces the
--   caller's value for the length of the call, so every caller, the importer
--   included, waits at most 15 seconds and then gets SQLSTATE 55P03. Both
--   numbers are held to the app's constants by rebuild-balance-lock.test.ts.
--
--   It replaces the account's history rather than upserting over it, so a row
--   from before the earliest transaction (one that moved later, or to another
--   account), or from the closed_date on, doesn't survive. An account with no
--   transactions ends with no rows. The INSERT keeps ON CONFLICT DO UPDATE:
--   ensureTodayBalances() writes today's row without the lock, and one that
--   commits between the DELETE and the INSERT would otherwise fail the INSERT.
--
--   EXECUTE is revoked from PUBLIC. Postgres grants it on every new function,
--   which would let finance_bi (read-only, with native SQL in Metabase) write
--   balance history through the definer's rights. 02-grants.sql grants it to
--   the roles that need it, and assert-grants.sql checks both.
-- ==============================================================
CREATE OR REPLACE FUNCTION rebuild_account_balance(p_account_id integer) RETURNS void
    LANGUAGE plpgsql
    VOLATILE
    SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    SET lock_timeout = '15s'
    AS $rebuild$
BEGIN
    PERFORM pg_advisory_xact_lock(463001, p_account_id);

    DELETE FROM public.account_balance_history WHERE account_id = p_account_id;

    WITH date_series AS (
        -- Every day from the account's earliest transaction to today. Empty
        -- when it has none: MIN() is NULL, and so is the series.
        SELECT generate_series(
            (SELECT MIN(DATE(transaction_date)) FROM public.transactions WHERE account_id = p_account_id),
            CURRENT_DATE,
            INTERVAL '1 day'
        )::DATE AS balance_date
    ),
    account_dates AS (
        -- The days the account was open. Joining accounts makes a missing
        -- account a no-op.
        SELECT a.account_id, d.balance_date
        FROM public.accounts a
        CROSS JOIN date_series d
        WHERE a.account_id = p_account_id
          AND (a.opened_date IS NULL OR a.opened_date <= d.balance_date)
          AND (a.closed_date IS NULL OR a.closed_date > d.balance_date)
    ),
    daily_transactions AS (
        SELECT
            account_id,
            DATE(transaction_date) AS balance_date,
            SUM(amount) AS daily_balance
        FROM public.transactions
        WHERE account_id = p_account_id
        GROUP BY account_id, DATE(transaction_date)
    ),
    daily_with_zeros AS (
        SELECT
            ad.account_id,
            ad.balance_date,
            COALESCE(dt.daily_balance, 0) AS daily_balance
        FROM account_dates ad
        LEFT JOIN daily_transactions dt
            ON ad.account_id = dt.account_id
           AND ad.balance_date = dt.balance_date
    ),
    final_balances AS (
        SELECT
            account_id,
            balance_date,
            daily_balance,
            SUM(daily_balance) OVER (
                PARTITION BY account_id
                ORDER BY balance_date
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS cumulative_balance
        FROM daily_with_zeros
    )
    INSERT INTO public.account_balance_history (account_id, balance_date, daily_balance, cumulative_balance)
    SELECT account_id, balance_date, daily_balance, cumulative_balance
    FROM final_balances
    ON CONFLICT (account_id, balance_date)
    DO UPDATE
    SET daily_balance = EXCLUDED.daily_balance,
        cumulative_balance = EXCLUDED.cumulative_balance;
END;
$rebuild$;--> statement-breakpoint
-- ==============================================================
-- The full rebuild, which init-script and the Finances_Test seed run. It goes
-- through the function, so it takes each account's lock too (#465), in
-- ascending id order, the order rebuildAccountBalances() locks in, so the two
-- can't deadlock. It commits after each account, so a save waits at most for
-- that one account's rebuild, not the whole run. A failure midway leaves the
-- accounts before it rebuilt and the rest as they were; each account's history
-- is consistent on its own, and rerunning is idempotent.
--
-- SECURITY INVOKER, and with no SET clause: Postgres refuses COMMIT in a
-- procedure that is SECURITY DEFINER or has a SET clause. So it qualifies what
-- it names instead of pinning search_path. Only its owner can run it, which
-- needs no grant: CALL it from psql in autocommit (psql -f is), since COMMIT
-- inside a procedure needs a CALL outside any transaction block.
-- ==============================================================
CREATE OR REPLACE PROCEDURE rebuild_all_account_balances()
    LANGUAGE plpgsql
    SECURITY INVOKER
    AS $rebuild_all$
DECLARE
    v_account_id integer;
BEGIN
    FOR v_account_id IN SELECT account_id FROM public.accounts ORDER BY account_id LOOP
        PERFORM public.rebuild_account_balance(v_account_id);
        COMMIT;
    END LOOP;
END;
$rebuild_all$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION rebuild_account_balance(integer) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON PROCEDURE rebuild_all_account_balances() FROM PUBLIC;--> statement-breakpoint
COMMENT ON FUNCTION rebuild_account_balance(integer) IS 'Replaces one account''s account_balance_history with the daily balances its transactions derive, under the per-account rebuild lock. The one copy of the rebuild: every writer calls it. See ADR 0010.';--> statement-breakpoint
COMMENT ON PROCEDURE rebuild_all_account_balances() IS 'Rebuilds every account through rebuild_account_balance(), in ascending id order, committing after each. CALL it outside a transaction block. See ADR 0010.';
