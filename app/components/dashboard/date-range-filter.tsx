"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { DateRangePicker } from "@/components/ui/date-range-picker";

interface DashboardDateRangeFilterProps {
  /** The page the range is for; every other parameter in the address is kept. */
  basePath?: string;
  /** What it reads with no range set: the page's default. */
  placeholder?: string;
  /** `false` for a range on a card, so a change doesn't scroll to the top (Issue #560). */
  scroll?: boolean;
  /** Parameters set along with every change, clearing the range included (Issue #560). */
  alsoSet?: Record<string, string>;
}

/** A page's date range, kept in the address as `dateFrom` and `dateTo`. */
export function DashboardDateRangeFilter({
  basePath = "/dashboard",
  placeholder = "Last 30 days (default)",
  scroll = true,
  alsoSet = {},
}: DashboardDateRangeFilterProps = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const handleChange = (from: string | undefined, to: string | undefined) => {
    const params = new URLSearchParams(searchParams.toString());
    if (from) params.set("dateFrom", from);
    else params.delete("dateFrom");
    if (to) params.set("dateTo", to);
    else params.delete("dateTo");
    for (const [name, value] of Object.entries(alsoSet)) params.set(name, value);
    const qs = params.toString();
    router.push(`${basePath}${qs ? `?${qs}` : ""}`, { scroll });
  };

  return (
    <DateRangePicker
      dateFrom={searchParams.get("dateFrom") ?? undefined}
      dateTo={searchParams.get("dateTo") ?? undefined}
      onChange={handleChange}
      placeholder={placeholder}
      className="w-[280px]"
    />
  );
}
