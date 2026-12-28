import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * The Accounts page shows every account's name, whole (Issue #528).
 *
 * Its type cards sat in three fixed columns, and each row cut the name short to
 * fit the status and balance beside it, down to nothing. Which columns a width
 * gets, where a row wraps, and what an ancestor clips are facts about a browser
 * that jsdom, which lays nothing out, can't see.
 *
 * The arrangement follows the room the page has (container queries), so each
 * width is checked with the sidebar open and collapsed. Nothing here writes to
 * the database.
 */

/** Liabilities beside Assets, or below them with each section's cards this many across. */
type Arrangement = "beside" | 1 | 2;

/**
 * Below 768px the sidebar is an overlay, closed until asked for, so there's one
 * state to check. 768px and 1024px sit on either side of the step to two cards
 * across, and 1280px and 1440px on either side of the step to three columns.
 */
const SIZES: { width: number; open: Arrangement; collapsed?: Arrangement }[] = [
  { width: 375, open: 1 },
  { width: 707, open: 2 },
  { width: 768, open: 1, collapsed: 2 },
  { width: 1024, open: 2, collapsed: 2 },
  { width: 1280, open: 2, collapsed: "beside" },
  { width: 1440, open: "beside", collapsed: "beside" },
];

const NAMES = 'main section a[href$="/edit"]';
const IDENTIFIERS = `${NAMES} ~ span`;
const BALANCES = "main section .tabular-nums";

async function openAccounts(page: Page) {
  // Idle, so React has hydrated before a test rewrites any text.
  await page.goto("/accounts", { waitUntil: "networkidle" });
  // A seeded row, so that an empty page can't pass.
  await expect(page.getByRole("link", { name: "Test Mortgage - Home" })).toBeAttached();
}

/**
 * The texts that don't show whole: past a side of the window, or past the edge
 * of an ancestor that clips, such as a truncated cell or a card that scrolls.
 */
function cut(texts: Locator): Promise<string[]> {
  return texts.evaluateAll((elements) =>
    elements
      .filter((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()];
        const width = document.documentElement.clientWidth;
        if (lines.some((line) => line.left < -0.5 || line.right > width + 0.5)) return true;
        for (let box: Element | null = element; box; box = box.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(box);
          if (overflowX === "visible" && overflowY === "visible") continue;
          const edge = box.getBoundingClientRect();
          const outside = lines.some(
            (line) =>
              line.left < edge.left - 0.5 ||
              line.right > edge.right + 0.5 ||
              line.top < edge.top - 0.5 ||
              line.bottom > edge.bottom + 0.5
          );
          if (outside) return true;
        }
        return lines.length === 0;
      })
      .map((element) => element.textContent ?? "")
  );
}

/** The balances that stick out of their type's box, the one with its heading. */
function outOfTheirBox(balances: Locator): Promise<string[]> {
  return balances.evaluateAll((elements) =>
    elements
      .filter((element) => {
        let box = element.parentElement!;
        while (!box.querySelector("h3")) box = box.parentElement!;
        const edge = box.getBoundingClientRect();
        const { left, right } = element.getBoundingClientRect();
        return left < edge.left - 0.5 || right > edge.right + 0.5;
      })
      .map((element) => element.textContent ?? "")
  );
}

/** The names a click at their first line's middle would miss. */
function unclickable(links: Locator): Promise<string[]> {
  return links.evaluateAll((elements) =>
    elements
      .filter((element) => {
        element.scrollIntoView({ block: "center" });
        const line = element.getClientRects()[0];
        const hit = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
        return !element.contains(hit);
      })
      .map((element) => element.textContent ?? "")
  );
}

/**
 * The names whose row isn't laid out as it should be. A name wraps only once it
 * has its row's whole line, rather than in a column squeezed beside its status.
 * The balance's figure, not only its box, ends at the row's right edge, on the
 * first line or the next, and fits that box.
 */
function misaligned(links: Locator): Promise<string[]> {
  return links.evaluateAll((elements) =>
    elements
      .filter((element) => {
        const cell = element.parentElement!;
        const row = cell.parentElement!;
        const balance = row.querySelector(".tabular-nums")!;
        const figure = document.createRange();
        figure.selectNodeContents(balance);
        const { paddingLeft, paddingRight } = getComputedStyle(row);
        const line = row.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
        const wrapped = cell.offsetHeight > 1.5 * parseFloat(getComputedStyle(cell).lineHeight);
        const end = row.getBoundingClientRect().right - parseFloat(paddingRight);
        return (
          (wrapped && cell.offsetWidth < line - 1) ||
          Math.abs(end - figure.getBoundingClientRect().right) > 1 ||
          balance.scrollWidth > balance.clientWidth
        );
      })
      .map((element) => element.textContent ?? "")
  );
}

/**
 * The identifiers broken over two lines, or set in from the name above. Each
 * seeded one fits a line, so it moves down whole and starts where the name does.
 */
function broken(identifiers: Locator): Promise<string[]> {
  return identifiers.evaluateAll((elements) =>
    elements
      .filter((element) => {
        const span = element as HTMLElement;
        const cell = span.parentElement!;
        const name = cell.querySelector("a")!;
        const twoLines = span.offsetHeight > 1.5 * parseFloat(getComputedStyle(cell).lineHeight);
        const below = span.offsetTop >= name.offsetTop + name.offsetHeight - 1;
        return twoLines || (below && Math.abs(span.offsetLeft - name.offsetLeft) > 1);
      })
      .map((element) => element.textContent ?? "")
  );
}

/** How far the page, or its content area, scrolls sideways. */
function sideways(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(
      ...[document.documentElement, document.querySelector("main")!].map(
        (box) => box.scrollWidth - box.clientWidth
      )
    )
  );
}

async function expectEverythingShows(page: Page) {
  expect(await cut(page.locator(NAMES))).toEqual([]);
  expect(await cut(page.locator(IDENTIFIERS))).toEqual([]);
  expect(await cut(page.locator(BALANCES))).toEqual([]);
  expect(await outOfTheirBox(page.locator(BALANCES))).toEqual([]);
  expect(await misaligned(page.locator(NAMES))).toEqual([]);
  expect(await sideways(page)).toBe(0);
}

/** Where the two sections and their cards ended up. */
function arrangement(page: Page) {
  return page.locator("main section").evaluateAll((sections) => {
    const [assets, liabilities] = sections.map((section) => {
      const cards = [...section.querySelectorAll('[data-slot="card"]')].map((card) =>
        card.getBoundingClientRect()
      );
      const box = section.getBoundingClientRect();
      return {
        box,
        across: cards.filter((card) => Math.abs(card.top - cards[0].top) < 1).length,
        // What's left under the last card: the section's padding and border,
        // unless a grid keeps an empty row.
        spare: box.bottom - Math.max(...cards.map((card) => card.bottom)),
        heights: cards.map((card) => card.height),
      };
    });
    return {
      beside: liabilities.box.left >= assets.box.right && liabilities.box.top === assets.box.top,
      below: liabilities.box.top >= assets.box.bottom,
      across: [assets.across, liabilities.across],
      spare: [assets.spare, liabilities.spare],
      liabilityHeights: liabilities.heights,
    };
  });
}

for (const { width, open, collapsed } of SIZES) {
  const states = [
    { sidebar: "open", expected: open },
    ...(collapsed ? [{ sidebar: "collapsed", expected: collapsed }] : []),
  ];

  for (const { sidebar, expected } of states) {
    test.describe(`at ${width}px, sidebar ${sidebar}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test.beforeEach(async ({ page, context, baseURL }) => {
        if (sidebar === "collapsed") {
          await context.addCookies([{ name: "sidebar_state", value: "false", url: baseURL! }]);
        }
        await openAccounts(page);
        if (width >= 768) {
          await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute(
            "data-state",
            sidebar === "open" ? "expanded" : "collapsed"
          );
        }
      });

      test("every name, identifier and balance shows whole, and a name takes a click", async ({
        page,
      }) => {
        await expectEverythingShows(page);
        expect(await broken(page.locator(IDENTIFIERS))).toEqual([]);
        expect(await unclickable(page.locator(NAMES))).toEqual([]);
      });

      // Longer than anything seeded, so this doesn't turn on how wide today's
      // names and balances are: an unbroken name and identifier, a balance in
      // the millions, and a closed account's wider status.
      test("a long name, identifier and balance still show whole", async ({ page }) => {
        const name = `Household${"EmergencyReserve".repeat(5)}`;
        await page.locator(NAMES).evaluateAll((links, text) => {
          for (const link of links) link.textContent = text;
        }, name);
        await page.locator(IDENTIFIERS).evaluateAll((identifiers) => {
          for (const identifier of identifiers) identifier.textContent = `···${"1234567890".repeat(8)}`;
        });
        await page.locator(BALANCES).evaluateAll((balances) => {
          for (const balance of balances) {
            balance.textContent = "-$1,234,567.00";
            balance.previousElementSibling!.textContent = "Closed";
          }
        });

        await expectEverythingShows(page);
        // Still there, so React didn't put the seeded text back before the checks.
        await expect(page.locator(NAMES).first()).toHaveText(name);
      });

      test(
        expected === "beside"
          ? "Liabilities sit beside Assets"
          : `Liabilities sit below Assets, with cards ${expected} across`,
        async ({ page }) => {
          const layout = await arrangement(page);
          expect(layout.beside).toBe(expected === "beside");
          expect(layout.below).toBe(expected !== "beside");
          // Beside, Assets keep two cards across and Liabilities stack theirs.
          expect(layout.across).toEqual(expected === "beside" ? [2, 1] : [expected, expected]);
          if (expected === "beside") {
            // Stacked, the two share the column's height evenly, whatever each holds.
            const [first, second] = layout.liabilityHeights;
            expect(Math.abs(first - second)).toBeLessThan(1);
          } else {
            for (const spare of layout.spare) expect(spare).toBeLessThan(24);
          }
        }
      );

      // The page's own width steps in at lg, whatever the sidebar does.
      test(`the page takes ${width < 1024 ? "all" : "three quarters"} of the content area`, async ({
        page,
      }) => {
        const share = await page
          .getByRole("heading", { level: 1 })
          .locator("xpath=../..")
          .evaluate((box) => box.clientWidth / box.parentElement!.clientWidth);
        expect(share).toBeCloseTo(width < 1024 ? 1 : 0.75, 2);
      });
    });
  }
}
