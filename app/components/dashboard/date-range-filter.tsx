"use client";

import { useLatestAddress } from "@/components/dashboard/latest-address";
import { DateRangePicker } from "@/components/ui/date-range-picker";

interface DashboardDateRangeFilterProps {
  /** The page the range is for; every other parameter in the address is kept. */
  basePath?: string;
  /** What it reads with no range set: the page's default. */
  placeholder?: string;
  /** `false` for a range on a card, so a change doesn't scroll to the top (Issue #560). */
  scroll?: boolean;
  /**
   * Parameters set along with every change, clearing the range included (Issue
   * #560), except one that another control's change, still loading, has changed.
   */
  alsoSet?: Record<string, string>;
}

/** A page's date range, kept in the address as `dateFrom` and `dateTo`. */
export function DashboardDateRangeFilter({
  basePath = "/dashboard",
  placeholder = "Last 30 days (default)",
  scroll = true,
  alsoSet = {},
}: DashboardDateRangeFilterProps = {}) {
  const { shown, latest, go } = useLatestAddress();

  const handleChange = (from: string | undefined, to: string | undefined) => {
    const params = new URLSearchParams(latest.toString());
    if (from) params.set("dateFrom", from);
    else params.delete("dateFrom");
    if (to) params.set("dateTo", to);
    else params.delete("dateTo");
    for (const [name, value] of Object.entries(alsoSet)) {
      if (latest.get(name) === shown.get(name)) params.set(name, value);
    }
    const qs = params.toString();
    go(`${basePath}${qs ? `?${qs}` : ""}`, { scroll });
  };

  return (
    <DateRangePicker
      dateFrom={shown.get("dateFrom") ?? undefined}
      dateTo={shown.get("dateTo") ?? undefined}
      onChange={handleChange}
      placeholder={placeholder}
      className="w-[280px]"
    />
  );
}
