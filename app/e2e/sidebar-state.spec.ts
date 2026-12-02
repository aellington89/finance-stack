import { test, expect, type Page } from "@playwright/test";

/**
 * The sidebar comes back the way it was left (Issue #118).
 *
 * SidebarProvider writes a `sidebar_state` cookie on each toggle, and the (app)
 * layout reads it on the server and passes it as `defaultOpen`. What a person
 * sees depends on facts only a browser has: that the cookie the client wrote is
 * sent back on the next request, with the attributes it was written with, and
 * that the server's HTML is already collapsed, so the page never paints
 * expanded and slides shut. The jsdom tests can check neither.
 *
 * It reads the server HTML directly rather than trusting toHaveAttribute after
 * a reload: that retries for up to ten seconds (playwright.config.ts), so a
 * sidebar that painted expanded and collapsed on the client would pass it. The
 * suite runs `next start`, where React doesn't report a hydration mismatch
 * either, so the HTML is the one place the first paint can be seen. Server and
 * client both start from the same defaultOpen, so a collapsed HTML is also a
 * hydration without a mismatch.
 *
 * Every test gets a fresh context from the saved session, so the cookie it
 * sets never reaches another spec. Nothing here touches the database.
 */

type SidebarState = "expanded" | "collapsed";

const YEAR_SECONDS = 60 * 60 * 24 * 365;
const DAY_SECONDS = 60 * 60 * 24;

const TOGGLE = "Toggle Sidebar";

function sidebar(page: Page) {
  return page.locator('[data-slot="sidebar"]');
}

/**
 * The trigger's onClick and the ⌘/Ctrl+B listener exist only once the page has
 * hydrated, so a toggle that lands earlier does nothing. Retried the way
 * today-balances.spec.ts retries its tabs, and it acts only while the sidebar
 * isn't already in the target state, so a retry after a toggle that did land
 * can't flip it back.
 */
async function toggleTo(page: Page, target: SidebarState, how: "trigger" | "shortcut") {
  await expect(async () => {
    if ((await sidebar(page).getAttribute("data-state")) !== target) {
      if (how === "trigger") {
        await page.getByRole("button", { name: TOGGLE }).click();
      } else {
        await page.keyboard.press("ControlOrMeta+b");
      }
    }
    await expect(sidebar(page)).toHaveAttribute("data-state", target, { timeout: 2_000 });
  }).toPass();
}

/**
 * The sidebar's state in the HTML the server sends for /dashboard, before any
 * client script runs. page.request shares the browser context's cookies, so it
 * sends exactly what a reload would.
 */
async function serverSidebarState(page: Page): Promise<string | undefined> {
  const response = await page.request.get("/dashboard");
  expect(response.ok()).toBe(true);
  const html = await response.text();
  const tags = html.match(/<div\b[^>]*\bdata-slot="sidebar"[^>]*>/g) ?? [];
  expect(tags, "expected exactly one desktop sidebar in the server HTML").toHaveLength(1);
  return tags[0]?.match(/\bdata-state="([^"]*)"/)?.[1];
}

test.describe("on desktop", () => {
  test("collapsing with the trigger survives a reload, and so does expanding", async ({
    page,
    context,
  }) => {
    await page.goto("/dashboard");
    await expect(sidebar(page)).toHaveAttribute("data-state", "expanded");

    await test.step("collapse, and the server renders it collapsed", async () => {
      await toggleTo(page, "collapsed", "trigger");
      expect(await serverSidebarState(page)).toBe("collapsed");
      await page.reload();
      await expect(sidebar(page)).toHaveAttribute("data-state", "collapsed");
    });

    await test.step("Tab skips the hidden sidebar and starts at the toggle", async () => {
      // The sidebar's links come before the page in the DOM. Collapsed, they
      // are off-screen, so the first Tab has to pass over them.
      await page.locator("body").focus();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: TOGGLE })).toBeFocused();
    });

    await test.step("the cookie is lax, site-wide, and lasts a year", async () => {
      const cookie = (await context.cookies()).find((c) => c.name === "sidebar_state");
      expect(cookie).toBeDefined();
      expect(cookie!.value).toBe("false");
      expect(cookie!.path).toBe("/");
      expect(cookie!.sameSite).toBe("Lax");
      const lifetime = cookie!.expires - Date.now() / 1000;
      expect(lifetime).toBeGreaterThan(YEAR_SECONDS - DAY_SECONDS);
      expect(lifetime).toBeLessThanOrEqual(YEAR_SECONDS + DAY_SECONDS);
    });

    await test.step("expand, and the server renders it expanded", async () => {
      await toggleTo(page, "expanded", "trigger");
      expect(await serverSidebarState(page)).toBe("expanded");
      await page.reload();
      await expect(sidebar(page)).toHaveAttribute("data-state", "expanded");
    });
  });

  test("collapsing with the keyboard shortcut survives a reload", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(sidebar(page)).toHaveAttribute("data-state", "expanded");

    await toggleTo(page, "collapsed", "shortcut");
    expect(await serverSidebarState(page)).toBe("collapsed");
    await page.reload();
    await expect(sidebar(page)).toHaveAttribute("data-state", "collapsed");
  });
});

test.describe("below md", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("the sheet starts closed whatever the cookie says, and opens", async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: "sidebar_state", value: "false", url: baseURL! }]);
    await page.goto("/dashboard");

    // The server can't see the viewport, so its HTML holds the (hidden) desktop
    // sidebar. Once the page hydrates, the mobile branch replaces it with a
    // Sheet, which renders nothing while closed. So no sidebar at all means
    // hydrated, and closed, with the cookie saying collapsed.
    const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
    await expect(sidebar(page)).toHaveCount(0);

    await expect(async () => {
      if ((await sheet.count()) === 0) {
        await page.getByRole("button", { name: TOGGLE }).click();
      }
      await expect(sheet).toBeVisible({ timeout: 2_000 });
    }).toPass();
  });
});
