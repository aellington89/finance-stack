import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter, useSearchParams } from "next/navigation";
import { BudgetCategoryPicker } from "@/components/accounting/budget-category-picker";

// Issue #560: the category the Budget tab's month-by-month chart shows.

const PATH = "/dashboard/accounting/budget";

const options = [
  { id: 12, name: "Dining" },
  { id: 7, name: "Groceries" },
  { id: 15, name: "Travel" },
];

// Every render shares one router (tests/jsdom/vitest-setup.ts).
const router = () => vi.mocked(useRouter).mock.results.at(-1)!.value;
const push = () => vi.mocked(router().push);
const replace = () => vi.mocked(router().replace);
const visited = () => [...push().mock.calls, ...replace().mock.calls];

const withParams = (qs: string) =>
  vi.mocked(useSearchParams).mockReturnValue(
    new URLSearchParams(qs) as unknown as ReturnType<typeof useSearchParams>
  );

const picker = () => screen.getByRole("combobox", { name: "Category" });

/** Opens the picker and gives its options as they're listed. */
async function open() {
  const user = userEvent.setup();
  await user.click(picker());
  return { user, listed: await screen.findAllByRole("option") };
}

async function pick(name: string) {
  const { user } = await open();
  await user.click(screen.getByRole("option", { name }));
}

describe("BudgetCategoryPicker (#560)", () => {
  it("is named Category and shows the category's name", () => {
    render(<BudgetCategoryPicker options={options} selected={7} />);
    expect(picker()).toHaveTextContent(/^Groceries/);
    expect(visited()).toEqual([]);
  });

  it("lists every category in the order given, with the one shown marked", async () => {
    render(<BudgetCategoryPicker options={options} selected={7} />);
    const { listed } = await open();
    expect(listed.map((o) => [o.textContent, o.getAttribute("aria-selected")])).toEqual([
      ["Dining", "false"],
      ["Groceries", "true"],
      ["Travel", "false"],
    ]);
  });

  it("asks for a category when the address names one it doesn't list", async () => {
    render(<BudgetCategoryPicker options={options} selected={null} />);
    expect(picker()).toHaveTextContent(/^Choose a category/);
    const { listed } = await open();
    expect(listed.map((o) => o.getAttribute("aria-selected"))).toEqual(["false", "false", "false"]);
  });

  it("puts the choice in the address, keeps the rest, and doesn't scroll", async () => {
    withParams("month=2026-10&dateFrom=2026-03-01&dateTo=2026-08-31");
    render(<BudgetCategoryPicker options={options} selected={12} />);
    await pick("Travel");
    expect(push()).toHaveBeenCalledExactlyOnceWith(
      `${PATH}?month=2026-10&dateFrom=2026-03-01&dateTo=2026-08-31&category=15`,
      { scroll: false }
    );
  });

  it.each([
    ["another", "category=12", 12],
    ["one it doesn't list", "category=banana", null],
  ])("replaces %s category in the address", async (_, qs, selected) => {
    withParams(`${qs}&month=2026-10`);
    render(<BudgetCategoryPicker options={options} selected={selected} />);
    await pick("Groceries");
    expect(push()).toHaveBeenCalledExactlyOnceWith(`${PATH}?category=7&month=2026-10`, {
      scroll: false,
    });
  });

  // While another category is loading, the picker still shows this one, and
  // picking it is how to go back. It's the same page, so Back skips it.
  it("goes back to the category already shown without a history entry", async () => {
    withParams("month=2026-10");
    render(<BudgetCategoryPicker options={options} selected={12} />);
    await pick("Dining");
    expect(replace()).toHaveBeenCalledExactlyOnceWith(`${PATH}?month=2026-10&category=12`, {
      scroll: false,
    });
    expect(push()).not.toHaveBeenCalled();
  });

  // Base UI's select goes back to its first value when a new list drops the one
  // shown, once focus has mounted its items. That would chart another category.
  it.each([
    ["none", null],
    ["another", 7],
  ])("goes nowhere when a new span drops the category shown for %s (AC9)", async (_, next) => {
    const { rerender } = render(<BudgetCategoryPicker options={options} selected={12} />);
    rerender(<BudgetCategoryPicker options={options} selected={15} />);
    await userEvent.setup().tab();
    expect(picker()).toHaveFocus();
    expect(await screen.findAllByRole("option", { hidden: true })).toHaveLength(3);

    rerender(<BudgetCategoryPicker options={options.slice(0, 2)} selected={next} />);
    await waitFor(() => expect(screen.getAllByRole("option", { hidden: true })).toHaveLength(2));
    expect(visited()).toEqual([]);
  });

  it("loads no category for letters typed on the closed picker", async () => {
    render(<BudgetCategoryPicker options={options} selected={12} />);
    const user = userEvent.setup();
    await user.tab();
    await screen.findAllByRole("option", { hidden: true });
    await user.keyboard("tr");
    expect(visited()).toEqual([]);
  });

  it("finds a category by typing in the open list, and Enter picks it", async () => {
    render(<BudgetCategoryPicker options={options} selected={12} />);
    const { user } = await open();
    await user.keyboard("tr");
    // Enter picks what's highlighted, which follows the letters a moment later.
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Travel" })).toHaveAttribute("data-highlighted")
    );
    await user.keyboard("{Enter}");
    expect(push()).toHaveBeenCalledExactlyOnceWith(`${PATH}?category=15`, { scroll: false });
  });
});
