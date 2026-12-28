import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * Buttons revealed by hovering a row also show for keyboard focus and on touch
 * screens (Issue #525).
 *
 * The settings cards' Edit and Delete buttons, and the date-range picker's
 * Delete on a saved range, sit at opacity 0 until the row is hovered. Without a
 * focus rule, Tab lands on a button nobody can see (WCAG 2.4.7), and a device
 * with no hover never shows them: Tailwind 4's hover: variants apply only under
 * `(hover: hover)`. Whether a media query or `:focus-visible` matches, and what
 * opacity the stylesheet then computes, are facts about a browser that jsdom
 * can't see. Nor can it see a row that pushes a button out of its card, where
 * opacity 1 shows nothing.
 *
 * The touch tests run in a context with `isMobile` and `hasTouch`, where
 * Chromium reports `(hover: none)`; each test asserts that first, so an
 * emulation that stopped doing so fails here rather than passing vacuously.
 *
 * Nothing here writes to the database. The saved range lives in the context's
 * localStorage, which every test gets fresh.
 */

const CATEGORIES = "/settings/categories";

/** The page's two cards, each a component of its own: EntityCard and AccountTypesCard. */
const CARDS = ["Transaction Categories", "Account Types"];

/**
 * The element whose opacity hides the button (the row's button group, or the
 * button itself), read once its fade has ended: a fade that has only begun still
 * reads as the value it's leaving.
 */
function opacityOf(locator: Locator): Promise<number> {
  return locator.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((fade) => fade.finished));
    return Number(getComputedStyle(el).opacity);
  });
}

/** Polled, for the moment before a fade starts. */
async function expectOpacity(locator: Locator, value: number) {
  await expect.poll(() => opacityOf(locator)).toBe(value);
}

/**
 * The labels of the buttons that stick out of a container's sides, by more than
 * the half pixel a popover's opening zoom can round to.
 */
function outside(containers: Locator, buttons: string): Promise<string[]> {
  return containers.evaluateAll(
    (elements, selector) =>
      elements.flatMap((element) => {
        const { left, right } = element.getBoundingClientRect();
        return [...element.querySelectorAll(selector)]
          .filter((button) => {
            const box = button.getBoundingClientRect();
            return box.left < left - 0.5 || box.right > right + 0.5;
          })
          .map((button) => button.getAttribute("aria-label") ?? "");
      }),
    buttons
  );
}

/** A card's first row that offers Edit and Delete. */
async function firstEditableRow(page: Page, cardTitle = CARDS[0]) {
  const card = page.locator('[data-slot="card"]').filter({
    has: page.locator('[data-slot="card-title"]').getByText(cardTitle, { exact: true }),
  });
  const edit = card.getByRole("button", { name: /^Edit / }).first();
  const name = (await edit.getAttribute("aria-label"))!.replace(/^Edit /, "");
  const del = card.getByRole("button", { name: `Delete ${name}`, exact: true });
  return { edit, del, group: edit.locator("xpath=..") };
}

/** Moves focus from Delete back to Edit with a key, so it counts as keyboard focus. */
async function tabBackToEdit(page: Page, edit: Locator, del: Locator) {
  await del.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(edit).toBeFocused();
}

async function hasNoHover(page: Page): Promise<boolean> {
  return page.evaluate(() => matchMedia("(hover: none)").matches);
}

test.describe("with a mouse and keyboard", () => {
  for (const card of CARDS) {
    test(`${card}: a row's Edit and Delete show while either has keyboard focus, and hide again once focus leaves`, async ({
      page,
    }) => {
      await page.goto(CATEGORIES);
      expect(await hasNoHover(page)).toBe(false);
      const { edit, del, group } = await firstEditableRow(page, card);

      await page.mouse.move(0, 0);
      await expectOpacity(group, 0);

      await tabBackToEdit(page, edit, del);
      await expectOpacity(group, 1);

      await page.keyboard.press("Tab");
      await expect(del).toBeFocused();
      await expectOpacity(group, 1);

      await page.keyboard.press("Tab");
      await expect(del).not.toBeFocused();
      await expectOpacity(group, 0);
    });
  }

  test("a row's dialog closed from the keyboard returns focus with the buttons showing", async ({
    page,
  }) => {
    await page.goto(CATEGORIES);
    const { edit, del, group } = await firstEditableRow(page);
    const dialog = page.getByRole("dialog");

    await page.mouse.move(0, 0);
    await tabBackToEdit(page, edit, del);
    // A key before hydration does nothing, so retry it until the dialog is open.
    await expect(async () => {
      if (!(await dialog.isVisible())) await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expectOpacity(group, 1);
  });

  test("a row's dialog opened and canceled with the mouse leaves the buttons hidden", async ({
    page,
  }) => {
    await page.goto(CATEGORIES);
    const { edit, group } = await firstEditableRow(page);
    const dialog = page.getByRole("dialog");

    // A click before hydration does nothing, so retry it until the dialog is open.
    await expect(async () => {
      if (!(await dialog.isVisible())) await edit.click();
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // The dialog hands focus back to Edit. No key put it there, so it mustn't
    // keep the row's buttons showing once the mouse has moved away.
    await expect(edit).toBeFocused();
    await page.mouse.move(0, 0);
    await expectOpacity(group, 0);
  });

  test("hovering a row still reveals its buttons, and they hide when the mouse leaves", async ({
    page,
  }) => {
    await page.goto(CATEGORIES);
    const { group } = await firstEditableRow(page);

    await page.mouse.move(0, 0);
    await expectOpacity(group, 0);

    await group.locator("xpath=..").hover();
    await expectOpacity(group, 1);

    await page.mouse.move(0, 0);
    await expectOpacity(group, 0);
  });

  // 1024px is where lg starts: the two cards sit side by side again, and a name
  // is cut short before its role badge wraps under it, but not to nothing. The
  // layout is the same for any pointer.
  test("at 1024px, a name beside a role badge keeps some width", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 915 });
    await page.goto(CATEGORIES);
    const badges = page.locator('[data-slot="card"] [data-slot="badge"]');
    await expect(badges.first()).toBeVisible();

    // Each badge is sized to leave its name 63px after the gap, a pixel under its
    // minimum, so the case doesn't turn on the fonts, the role labels, or whether
    // scrollbars take room. The badge's transition-all is off, so the width
    // applies at once.
    const rows = await badges.evaluateAll((all) =>
      (all as HTMLElement[]).map((badge) => {
        const taken = 63 + parseFloat(getComputedStyle(badge.parentElement!).columnGap);
        badge.style.transition = "none";
        badge.style.width = `calc(100% - ${taken}px)`;
        const line = badge.parentElement!.getBoundingClientRect().width;
        return {
          // 0 when the badge took the width set on it.
          miss: line - badge.getBoundingClientRect().width - taken,
          name: (badge.previousElementSibling as HTMLElement).clientWidth,
        };
      })
    );
    // A width that didn't apply, under a cap say, could pass without the minimum.
    for (const row of rows) expect(row.miss).toBeCloseTo(0, 0);
    // The name's lg:min-w-16, in entity-card.tsx, wraps the badge instead.
    expect(Math.min(...rows.map((row) => row.name))).toBeGreaterThanOrEqual(64);
  });

  // A role changes the Liabilities totals, so one too long for its line wraps
  // inside its badge rather than being cut short.
  test("at 1024px, a role too long for its line wraps and shows whole", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 915 });
    await page.goto(CATEGORIES);
    const badges = page.locator('[data-slot="card"] [data-slot="badge"]');
    await expect(badges.first()).toBeVisible();

    // Each line is capped at 100px, narrower than it is where scrollbars take
    // room, so a long role has to wrap whether or not they do.
    const shown = await badges.evaluateAll((all) =>
      (all as HTMLElement[]).map((badge) => {
        badge.parentElement!.style.maxWidth = "100px";
        const boxes = [badge, ...badge.querySelectorAll<HTMLElement>("*")];

        // The badge also clips at its curve, inside the border, which scroll
        // sizes don't show: look for a corner of a line of text outside it.
        const style = getComputedStyle(badge);
        const outer = badge.getBoundingClientRect();
        const border = parseFloat(style.borderTopWidth);
        const radius =
          Math.min(parseFloat(style.borderTopLeftRadius), outer.width / 2, outer.height / 2) - border;
        /** How far into a corner's square a point is, along one side. */
        const past = (at: number, size: number) => Math.max(radius - at, at - (size - radius), 0);
        const text = document.createRange();
        text.selectNodeContents(badge);
        const inCorner = [...text.getClientRects()].some((line) =>
          [line.left, line.right].some((x) =>
            [line.top, line.bottom].some((y) => {
              const across = past(x - outer.left - border, outer.width - 2 * border);
              const down = past(y - outer.top - border, outer.height - 2 * border);
              return Math.hypot(across, down) > radius;
            })
          )
        );

        return {
          role: badge.textContent,
          // Cut off at the side by truncate, below by a fixed height, or at a
          // corner by the curve.
          cut:
            inCorner ||
            boxes.some(
              (box) => box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight
            ),
          height: badge.offsetHeight,
        };
      })
    );
    expect(shown.filter((badge) => badge.cut).map((badge) => badge.role)).toEqual([]);
    // One line is 20px, so a taller badge says the cap made a role wrap.
    expect(Math.max(...shown.map((badge) => badge.height))).toBeGreaterThan(20);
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

  // 360px and 412px are phones, and 768px a tablet held upright.
  for (const width of [360, 412, 768]) {
    test(`at ${width}px, every row's buttons are inside their card, beside a whole name`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 915 });
      await page.goto(CATEGORIES);
      expect(await hasNoHover(page)).toBe(true);
      // A role badge is what takes the room, so there must be one to measure.
      const cards = page.locator('[data-slot="card"]');
      await expect(cards.locator('[data-slot="badge"]').first()).toBeVisible();

      const buttons = 'button[aria-label^="Edit "], button[aria-label^="Delete "], button[aria-label$=" is protected"]';
      expect(await outside(cards, buttons)).toEqual([]);

      // And the row still says which one it is: a name is cut short only if it
      // has a line to itself and is too long even for that. A role wraps instead.
      const cut = await cards
        .filter({ hasText: CARDS[0] })
        .locator("span.truncate")
        .evaluateAll((texts) =>
          texts
            .filter((text) => text.scrollWidth > text.clientWidth)
            .filter((text) => text.clientWidth < text.parentElement!.clientWidth)
            .map((text) => text.textContent)
        );
      expect(cut).toEqual([]);
    });
  }

  test("a saved date range's Delete is visible, on its row", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "dateRangeMacros",
        JSON.stringify({
          version: 1,
          // Long enough to need truncating, which is what keeps Delete on the row.
          macros: [
            { id: "e2e-525", name: "E2E household spending, last quarter", scope: "last", count: 3, unit: "months" },
          ],
        })
      );
    });
    await page.goto("/dashboard");
    expect(await hasNoHover(page)).toBe(true);

    const trigger = page.getByRole("button", { name: "Last 30 days (default)" });
    const del = page.getByRole("button", { name: "Delete E2E household spending, last quarter", exact: true });
    // A tap before hydration does nothing, so retry it until the popover is open.
    await expect(async () => {
      if (!(await del.isVisible())) await trigger.click();
      await expect(del).toBeAttached({ timeout: 2_000 });
    }).toPass();

    await expectOpacity(del, 1);
    expect(await outside(del.locator("xpath=.."), 'button[aria-label^="Delete "]')).toEqual([]);
  });
});
