import { test, expect, type Page } from "@playwright/test";

/**
 * Tab doesn't stop on a chart's internal drawing layers (PR #538).
 *
 * recharts renders each chart's layers into portal `<g>` elements. React
 * attaches focus listeners to portal containers, and Chromium then makes a
 * bare `<g>` tabbable, so on recharts 3.11.0 Tab stopped on every layer: 12
 * times on the dashboard, with nothing to act on. recharts 3.11.1 gives them
 * `tabindex="-1"` again. jsdom has no such behavior, so
 * tests/unit/components/chart-accessible-names.test.tsx passes either way, and
 * counting `[tabindex]` attributes misleads: the fix adds them. Only walking
 * Tab in a real browser shows the stops.
 *
 * The one stop a chart may take is its `svg.recharts-surface`, which recharts
 * makes focusable for keyboard access (the two Liabilities charts). Nothing
 * here touches the database.
 */

const MAX_PRESSES = 60;

/**
 * Presses Tab from the top of the page until focus comes back to an element it
 * has already visited, or leaves the document, and returns a description of
 * every stop inside a chart.
 */
async function chartTabStops(page: Page): Promise<string[]> {
  const inChart: string[] = [];
  for (let i = 0; i < MAX_PRESSES; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | SVGElement | null;
      if (!el || el === document.body) return null;
      const seen = el.dataset.tabWalk === "1";
      el.dataset.tabWalk = "1";
      const chart = el.closest(".recharts-wrapper") !== null;
      return { seen, chart, desc: `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""}` };
    });
    if (stop === null || stop.seen) return inChart;
    if (stop.chart) inChart.push(stop.desc);
  }
  throw new Error(`focus didn't wrap within ${MAX_PRESSES} Tab presses`);
}

async function openChartPage(page: Page, path: string, charts: number) {
  await page.goto(path);
  // Charts draw only after hydration and a measured container.
  await expect(page.locator(".recharts-wrapper")).toHaveCount(charts);
  await page.waitForLoadState("networkidle");
}

test("the dashboard's charts take no Tab stop", async ({ page }) => {
  await openChartPage(page, "/dashboard", 3);
  expect(await chartTabStops(page)).toEqual([]);
});

test("a Liabilities chart takes one Tab stop, on its surface", async ({ page }) => {
  await openChartPage(page, "/dashboard/liabilities", 3);
  const stops = await chartTabStops(page);
  expect(stops).toHaveLength(2);
  for (const stop of stops) expect(stop).toMatch(/^svg\.recharts-surface\b/);
});
