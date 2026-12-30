CREATE VIEW "public"."v_account_balances_daily" AS (
SELECT b.balance_date, a.account_id, a.account_name, at.account_type_id, at.account_type,
       atc.account_type_category_id, atc.account_type_category,
       COALESCE(a.liquidity_class, at.liquidity_class) AS liquidity_class, b.balance,
       atc.account_type_category_id IN (1, 2, 3, 4) AS is_asset,
       atc.account_type_category_id IN (5, 6) AS is_liability,
       atc.account_type_category_id <> 2 AS in_net_worth
FROM (
  SELECT h.account_id, h.balance_date, h.cumulative_balance AS balance
  FROM account_balance_history h
  UNION ALL
  -- The days since the last stored row, at its balance.
  SELECT o.account_id, l.balance_date + n.day, l.cumulative_balance
  FROM accounts o
  JOIN LATERAL (
    SELECT h.balance_date, h.cumulative_balance FROM account_balance_history h
    WHERE h.account_id = o.account_id ORDER BY h.balance_date DESC LIMIT 1
  ) l ON true
  CROSS JOIN LATERAL
    generate_series(1, LEAST(CURRENT_DATE, o.closed_date - 1) - l.balance_date) n(day)
) b
JOIN accounts a USING (account_id)
JOIN account_types at USING (account_type_id)
JOIN account_type_categories atc USING (account_type_category_id)
WHERE (a.opened_date IS NULL OR a.opened_date <= b.balance_date)
  AND (a.closed_date IS NULL OR a.closed_date > b.balance_date)
);--> statement-breakpoint
CREATE VIEW "public"."v_net_worth_daily" AS (
SELECT balance_date,
       COALESCE(sum(balance) FILTER (WHERE is_asset), 0) AS total_assets,
       COALESCE(sum(balance) FILTER (WHERE is_liability), 0) AS total_liabilities,
       COALESCE(sum(balance) FILTER (WHERE in_net_worth), 0) AS net_worth
FROM v_account_balances_daily
GROUP BY balance_date
);