import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * Buttons revealed by hovering a row also show for keyboard focus and on touch
 * screens (Issue #525).
 *
 * The settings cards' Edit and Delete buttons, and the date-range picker's
 * Delete on a saved range, sit at opacity 0 until the row is hovered. Without a
 * focus rule, Tab lands on a button nobody can see (WCAG 2.4.7), and a device
 * with no hover never shows them: Tailwind 4's hover: variants apply only under
 * `(hover: hover)`. Whether a media query matches, and what opacity the
 * stylesheet then computes, are facts about a browser that jsdom can't see.
 *
 * The touch tests run in a context with `isMobile` and `hasTouch`, where
 * Chromium reports `(hover: none)`; each test asserts that first, so an
 * emulation that stopped doing so fails here rather than passing vacuously.
 *
 * Nothing here writes to the database. The saved range lives in the context's
 * localStorage, which every test gets fresh.
 */

const CATEGORIES = "/settings/categories";

/** The element whose opacity hides the button: the row's button group, or the button itself. */
function opacityOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => Number(getComputedStyle(el).opacity));
}

/** Polled, because the group fades over `transition-opacity`'s 150ms. */
async function expectOpacity(locator: Locator, value: number) {
  await expect.poll(() => opacityOf(locator)).toBe(value);
}

/** The first row on the Transaction Categories card that offers Edit and Delete. */
function firstEditableRow(page: Page) {
  const edit = page.getByRole("button", { name: /^Edit / }).first();
  return { edit, group: edit.locator("xpath=..") };
}

async function hasNoHover(page: Page): Promise<boolean> {
  return page.evaluate(() => matchMedia("(hover: none)").matches);
}

test.describe("with a mouse and keyboard", () => {
  test("a row's Edit and Delete show while either has focus, and hide again once focus leaves", async ({
    page,
  }) => {
    await page.goto(CATEGORIES);
    expect(await hasNoHover(page)).toBe(false);

    const { edit, group } = firstEditableRow(page);
    const name = (await edit.getAttribute("aria-label"))!.replace(/^Edit /, "");
    const del = page.getByRole("button", { name: `Delete ${name}`, exact: true });

    await page.mouse.move(0, 0);
    await expectOpacity(group, 0);

    await edit.focus();
    await expectOpacity(group, 1);

    await page.keyboard.press("Tab");
    await expect(del).toBeFocused();
    await expectOpacity(group, 1);

    await page.keyboard.press("Tab");
    await expect(del).not.toBeFocused();
    await expectOpacity(group, 0);
  });

  test("hovering a row still reveals its buttons, and they hide when the mouse leaves", async ({
    page,
  }) => {
    await page.goto(CATEGORIES);
    const { group } = firstEditableRow(page);

    await page.mouse.move(0, 0);
    await expectOpacity(group, 0);

    await group.locator("xpath=..").hover();
    await expectOpacity(group, 1);

    await page.mouse.move(0, 0);
    await expectOpacity(group, 0);
  });
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });

  // Categories renders both components, EntityCard and AccountTypesCard.
  // /settings/admin uses EntityCard too, but every row it shows on
  // Finances_Test ships with the app and is locked, so it has no Edit to find.
  test("every row's Edit and Delete are visible without any interaction", async ({ page }) => {
    await page.goto(CATEGORIES);
    expect(await hasNoHover(page)).toBe(true);

    const edits = page.getByRole("button", { name: /^Edit / });
    await expect(edits.first()).toBeAttached();
    const count = await edits.count();
    for (let i = 0; i < count; i++) {
      await expectOpacity(edits.nth(i).locator("xpath=.."), 1);
    }
  });

  test("a saved date range's Delete is visible", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "dateRangeMacros",
        JSON.stringify({
          version: 1,
          macros: [{ id: "e2e-525", name: "E2E range", scope: "last", count: 3, unit: "months" }],
        })
      );
    });
    await page.goto("/dashboard");
    expect(await hasNoHover(page)).toBe(true);

    const trigger = page.locator("main button:has(svg.lucide-calendar)").first();
    const del = page.getByRole("button", { name: "Delete E2E range", exact: true });
    // A tap before hydration does nothing, so retry it until the popover is open.
    await expect(async () => {
      if (!(await del.isVisible())) await trigger.click();
      await expect(del).toBeAttached({ timeout: 2_000 });
    }).toPass();

    await expectOpacity(del, 1);
  });
});
