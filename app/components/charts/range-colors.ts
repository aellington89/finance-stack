// Hardcoded hex colors, the same in both themes. An SVG fill or stroke attribute
// can take a theme token too, as var(--token) (utilization-bands.ts does).
// GaugeBadge's segment colors, shared by the dashboard's gauges and the Budget
// tab's (Issue #543), whose month-by-month chart takes its bars' blue from here
// too (Issue #560).
export const RANGE_COLORS = {
  red: "#e23670",
  yellow: "#eab308",
  green: "#2eb88a",
  blue: "#2662d9",
} as const;
