"use client";

import type { Select as SelectPrimitive } from "@base-ui/react/select";
import { useRouter, useSearchParams } from "next/navigation";
import type { BudgetChartOption } from "@/components/accounting/budget-chart-view";
import { budgetHref } from "@/components/accounting/budget-view";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";

interface BudgetCategoryPickerProps {
  /** The categories with a budget in the chart's months, in the order to list them. */
  options: BudgetChartOption[];
  /** The category shown, or `null` when the address names one that isn't listed. */
  selected: number | null;
}

/**
 * Which budget the Budget tab's month-by-month chart shows (Issue #560), kept in
 * the address as `category`. It shows the old one until the new page arrives, as
 * the chart does, so picking the one shown isn't ignored: it's how to go back
 * while another is loading. It replaces the address, since the page is the same.
 */
export function BudgetCategoryPicker({ options, selected }: BudgetCategoryPickerProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const handleChange = (
    id: number | null,
    { reason }: SelectPrimitive.Root.ChangeEventDetails
  ) => {
    // Only a pick goes anywhere. The select also changes itself, back to its first
    // value, when a new span's list drops the one shown, which would chart another
    // category. Letters typed on the closed picker look the same, so they do nothing.
    if (id === null || reason !== "item-press") return;
    const go = id === selected ? router.replace : router.push;
    go(budgetHref(searchParams, { category: String(id) }), { scroll: false });
  };

  return (
    <Select value={selected} onValueChange={handleChange}>
      {/* Named explicitly: a combobox never takes its name from its content. */}
      <SelectTrigger aria-label="Category" className="w-56">
        <span className="truncate px-0.5">
          {options.find(({ id }) => id === selected)?.name ?? "Choose a category"}
        </span>
      </SelectTrigger>
      {/* As wide as its longest name, which wraps where the screen is narrower: at
          the trigger's width, on one line, a long one is cut off. */}
      <SelectContent className="w-auto min-w-(--anchor-width) max-w-(--available-width)">
        {options.map(({ id, name }) => (
          <SelectItem key={id} value={id}>
            <span className="whitespace-normal">{name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
