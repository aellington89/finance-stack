import { test, expect, type Page } from "@playwright/test";

import { E2E_ACCOUNT_PREFIX } from "./fixtures/constants";
import { withClient } from "./fixtures/db";

/**
 * A page reached by a tab click gives a new account its first balance (Issues
 * #408, #711).
 *
 * An account with no transactions has no balance to show until
 * ensureTodayBalances() writes its first $0.00 row, and the dashboard layout's
 * call to it is not enough: a soft navigation between tabs re-renders only the
 * page segment, so the layout is not rendered at all. An account added since
 * the dashboard loaded, in another tab say, would then be missing from the
 * page, and a card's limit from its available credit. So each page awaits the
 * call itself.
 *
 * Nothing below the browser can fail on this. Whether the layout renders is the
 * App Router's decision, made on the client's router state, and the
 * integration tests call the query functions directly. Hence a second spec
 * beside the money path.
 *
 * Each case goes straight from Summary to the page it checks, since any other
 * balance page on the way would write the row for it.
 */

/**
 * A tab click is router.push(), a soft navigation. Asserting the marker set
 * after the last hard load is still there is what proves no full reload
 * happened. A full reload would render the layout and pass the spec without
 * exercising the page's own call.
 */
async function softNavigate(page: Page, tab: string, path: string) {
  // Retried because a click that lands before the tabs hydrate does nothing.
  await expect(async () => {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await page.waitForURL((url) => url.pathname === path, { timeout: 2_000 });
  }).toPass();
  expect(
    await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload),
    `navigating to ${path} reloaded the page instead of a soft navigation`
  ).toBe(true);
}

/** Opens Summary, then adds a card the way another tab would: nothing here reloads. */
async function addCardAfterSummaryLoads(page: Page, label: string): Promise<string> {
  // Teardown deletes accounts by prefix (fixtures/db.ts), and their terms with them.
  const name = `${E2E_ACCOUNT_PREFIX} ${label} ${Date.now()}`;

  // Idle, so that no request from this load is left to write the card's row.
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await page.evaluate(() => {
    (window as unknown as { __noReload?: boolean }).__noReload = true;
  });

  await withClient(async (client) => {
    const { rows } = await client.query<{ account_id: number }>(
      `INSERT INTO accounts (account_name, account_type_id)
       SELECT $1, account_type_id FROM account_types WHERE account_type = 'Credit Card'
       RETURNING account_id`,
      [name]
    );
    expect(rows, "seeded account type 'Credit Card' not found").toHaveLength(1);
    // Cards and lines on Liabilities lists only accounts with a limit.
    await client.query(
      `INSERT INTO account_terms (account_id, effective_on, credit_limit)
       VALUES ($1, CURRENT_DATE, 4321)`,
      [rows[0].account_id]
    );
  });
  return name;
}

/** Fails if something other than the page under test already wrote the card's row. */
async function expectNoBalanceYet(name: string) {
  const { rows } = await withClient((client) =>
    client.query(
      `SELECT 1 FROM account_balance_history
       JOIN accounts USING (account_id) WHERE account_name = $1`,
      [name]
    )
  );
  expect(rows, "the card had a balance row before the tab click").toHaveLength(0);
}

test("Liabilities lists a card added since the dashboard loaded", async ({ page }) => {
  const name = await addCardAfterSummaryLoads(page, "new card, liabilities");
  await expectNoBalanceYet(name);

  await softNavigate(page, "Liabilities", "/dashboard/liabilities");

  await expect(page.getByRole("listitem").filter({ hasText: name })).toContainText(
    "$0.00 of $4,321.00"
  );
});

test("Accounts lists a card added since the dashboard loaded", async ({ page }) => {
  const name = await addCardAfterSummaryLoads(page, "new card, accounts");
  await expectNoBalanceYet(name);

  await softNavigate(page, "Accounts", "/dashboard/accounts");

  // Both sections start collapsed. The second one is Liabilities.
  await page.getByTitle("Expand all").nth(1).click();
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText("$0.00");
});
