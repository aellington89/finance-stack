import { createContext, startTransition, use, useContext, useEffect, useMemo, useState } from "react";
import { afterAll, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { act, configure, fireEvent, getConfig, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { useRouter, useSearchParams } from "next/navigation";
import type { NextRouter } from "next/router";
import { BudgetCategoryPicker } from "@/components/accounting/budget-category-picker";
import { BudgetMonthNav } from "@/components/accounting/budget-month-nav";
import { BUDGET_PATH } from "@/components/accounting/budget-view";
import { DashboardDateRangeFilter } from "@/components/dashboard/date-range-filter";
import { LatestAddressProvider } from "@/components/dashboard/latest-address";

// Issue #560 (AC7): a control used while another's change is still loading keeps
// it. The Budget tab's three controls are real; the router is a stand-in that
// loads as Next's does. A push suspends the page inside its transition until the
// test lets it arrive, and a later one takes its place.

const options = [
  { id: 12, name: "Dining" },
  { id: 15, name: "Travel" },
];

const ShownParams = createContext(new URLSearchParams());
const useShownParams = () => useContext(ShownParams);

let showAddress: (address: string | Promise<string>) => void;
let finishLoading: () => void;

// Testing Library fires each event inside a synchronous act(), where React never
// retries a transition that suspends, so here events fire as in a browser.
const { eventWrapper } = getConfig();
beforeAll(() => configure({ eventWrapper: (fire) => fire() }));
afterAll(() => configure({ eventWrapper }));

const router = () => vi.mocked(useRouter)();
const pushed = () => vi.mocked(router().push);
const replaced = () => vi.mocked(router().replace);

/** Starts loading an address, as Next's push and replace do. */
const load = (href: string) => {
  let resolve: (qs: string) => void;
  const page = new Promise<string>((r) => (resolve = r));
  finishLoading = () => resolve(href.split("?")[1] ?? "");
  startTransition(() => showAddress(page));
};

beforeEach(() => {
  vi.mocked(useSearchParams).mockImplementation(
    useShownParams as unknown as typeof useSearchParams
  );
  pushed().mockImplementation(load);
  replaced().mockImplementation(load);
  vi.mocked(router().prefetch).mockReturnValue(Promise.resolve() as never);
});

/** The tab's controls, on an address. Dining is the default category. */
function Tab({ start }: { start: string }) {
  const [address, setAddress] = useState<string | Promise<string>>(start);
  useEffect(() => {
    showAddress = setAddress;
  }, []);
  const qs = typeof address === "string" ? address : use(address);
  const params = useMemo(() => new URLSearchParams(qs), [qs]);
  const selected = Number(params.get("category") ?? 12);
  return (
    // Outside Next's build, next/link is the Pages Router's, which leaves a click
    // to the browser without a router of its own. Both call onNavigate alike.
    <RouterContext value={router() as unknown as NextRouter}>
      <ShownParams value={params}>
        <LatestAddressProvider>
          <BudgetMonthNav
            month={params.get("month") ?? "2026-12"}
            current="2026-12"
            earliest="2026-03"
          />
          <BudgetCategoryPicker options={options} selected={selected} />
          <DashboardDateRangeFilter
            basePath={BUDGET_PATH}
            placeholder="Last 12 months (default)"
            scroll={false}
            alsoSet={{ category: String(selected) }}
          />
        </LatestAddressProvider>
      </ShownParams>
    </RouterContext>
  );
}

const renderTab = (start = "") => render(<Tab start={start} />);
const arrive = () => act(async () => finishLoading());

const picker = () => screen.getByRole("combobox", { name: "Category" });

async function pick(name = "Travel") {
  const user = userEvent.setup();
  await user.click(picker());
  await user.click(await screen.findByRole("option", { name }));
}

/** Types a range over the one shown, none by default, and applies it. */
async function range(from = "2026-04-01", to = "2026-08-31") {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /default|–/ }));
  const [start, end] = await screen.findAllByPlaceholderText("YYYY-MM-DD");
  await user.clear(start);
  await user.type(start, from);
  await user.clear(end);
  await user.type(end, to);
  await user.click(screen.getAllByRole("button", { name: "Apply" }).at(-1)!);
}

async function clearRange() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /default|–/ }));
  await user.click(await screen.findByRole("button", { name: "Clear" }));
}

const follow = (name: RegExp) => async () => {
  await userEvent.setup().click(screen.getByRole("link", { name }));
};
const previousMonth = follow(/^Previous month/);
const nextMonth = follow(/^Next month/);
const thisMonth = follow(/^This month/);

/** The last address pushed, as its parameters in any order. */
function lastPushed() {
  const [href, options] = pushed().mock.calls.at(-1)!;
  const { pathname, searchParams } = new URL(href, "http://localhost");
  expect(pathname).toBe(BUDGET_PATH);
  expect(options).toEqual({ scroll: false });
  return Object.fromEntries(searchParams);
}

const RANGE = { dateFrom: "2026-04-01", dateTo: "2026-08-31" };
const TRAVEL = { category: "15" };
const NOVEMBER = { month: "2026-11" };
// A new range also sets the category on screen.
const DINING = { category: "12" };

describe("a control used while another's change is loading (#560 AC7)", () => {
  it.each([
    ["a category, then a range", [pick, range], { ...TRAVEL, ...RANGE }],
    ["a range, then a category", [range, pick], { ...RANGE, ...TRAVEL }],
    ["a category, then ‹", [pick, previousMonth], { ...TRAVEL, ...NOVEMBER }],
    ["‹, then a category", [previousMonth, pick], { ...NOVEMBER, ...TRAVEL }],
    ["a range, then ‹", [range, previousMonth], { ...RANGE, ...DINING, ...NOVEMBER }],
    ["‹, then a range", [previousMonth, range], { ...NOVEMBER, ...RANGE, ...DINING }],
    ["‹, a category, then a range", [previousMonth, pick, range], { ...NOVEMBER, ...TRAVEL, ...RANGE }],
  ])("keeps both: %s", async (_, controls, expected) => {
    renderTab();
    for (const control of controls) await control();
    expect(pushed()).toHaveBeenCalledTimes(controls.length);
    expect(lastPushed()).toEqual(expected);
  });

  it.each([
    ["›", nextMonth, { ...TRAVEL, ...NOVEMBER }],
    ["This month", thisMonth, TRAVEL],
  ])("keeps a category that's loading with %s", async (_, control, expected) => {
    renderTab("month=2026-10");
    await pick();
    await control();
    expect(pushed()).toHaveBeenCalledTimes(2);
    expect(lastPushed()).toEqual(expected);
  });

  it.each([
    ["›", nextMonth, { ...NOVEMBER, ...TRAVEL }],
    ["This month", thisMonth, TRAVEL],
  ])("keeps the month %s is loading, with a category", async (_, control, expected) => {
    renderTab("month=2026-10");
    await control();
    await pick();
    expect(pushed()).toHaveBeenCalledTimes(2);
    expect(lastPushed()).toEqual(expected);
  });

  it("keeps a category that's loading over the one in the address, in a new range", async () => {
    renderTab("category=12");
    await pick();
    await range();
    expect(lastPushed()).toEqual({ ...TRAVEL, ...RANGE });
  });

  it("shows the old category, range and month until the page arrives", async () => {
    renderTab();
    await pick();
    await range();
    await previousMonth();
    expect(picker()).toHaveTextContent(/^Dining/);
    expect(screen.getByRole("button", { name: "Last 12 months (default)" })).toBeInTheDocument();
    expect(screen.getByText("December 2026")).toBeInTheDocument();

    await arrive();
    expect(picker()).toHaveTextContent(/^Travel/);
    expect(screen.getByRole("button", { name: "Apr 1 – Aug 31, 2026" })).toBeInTheDocument();
    expect(screen.getByText("November 2026")).toBeInTheDocument();
  });

  it("builds on the new address once it arrives", async () => {
    renderTab();
    await pick();
    await arrive();
    await previousMonth();
    expect(lastPushed()).toEqual({ ...TRAVEL, ...NOVEMBER });
  });

  it("leaves a Ctrl+click to the browser, on an address with the change", async () => {
    renderTab();
    await pick();
    const link = screen.getByRole("link", { name: /^Previous month/ });
    expect(link).toHaveAttribute("href", `${BUDGET_PATH}?category=15&month=2026-11`);
    // jsdom can't open a tab, so stop the click once it's past the link's handlers.
    let taken: boolean | undefined;
    const stop = (event: Event) => {
      taken = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", stop, { once: true });
    fireEvent.click(link, { ctrlKey: true });
    expect(taken).toBe(false);
    expect(pushed()).toHaveBeenCalledTimes(1);
  });

  it("forgets a change that Back dropped", async () => {
    renderTab("month=2026-10");
    await pick();
    expect(screen.getByRole("link", { name: "This month" })).toHaveAttribute(
      "href",
      `${BUDGET_PATH}?category=15`
    );
    await act(async () => startTransition(() => showAddress("month=2026-08")));
    expect(screen.getByRole("link", { name: "Previous month: July 2026" })).toHaveAttribute(
      "href",
      `${BUDGET_PATH}?month=2026-07`
    );
  });
});

describe("picking the category already shown (#560)", () => {
  it("replaces the address while another category loads, since the page is the same", async () => {
    renderTab();
    await pick("Travel");
    await pick("Dining");
    expect(replaced()).toHaveBeenCalledExactlyOnceWith(`${BUDGET_PATH}?category=12`, {
      scroll: false,
    });
    expect(pushed()).toHaveBeenCalledTimes(1);
  });

  it("replaces the address when the rest is the same in another order", async () => {
    renderTab("dateFrom=2026-04-01&dateTo=2026-08-31&month=2026-10&category=12");
    await clearRange();
    await range();
    await pick("Dining");
    expect(replaced()).toHaveBeenCalledExactlyOnceWith(
      `${BUDGET_PATH}?month=2026-10&category=12&dateFrom=2026-04-01&dateTo=2026-08-31`,
      { scroll: false }
    );
  });

  it("pushes while a range loads, so Back still returns to the page shown", async () => {
    renderTab();
    await range();
    await pick("Dining");
    expect(replaced()).not.toHaveBeenCalled();
    expect(pushed()).toHaveBeenCalledTimes(2);
    expect(lastPushed()).toEqual({ ...RANGE, ...DINING });
  });
});
