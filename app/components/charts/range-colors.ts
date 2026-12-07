// Hardcoded hex colors — SVG presentation attributes can't resolve CSS vars.
// GaugeBadge's segment colors, shared by the dashboard's gauges and the Budget
// tab's (Issue #543).
export const RANGE_COLORS = {
  red: "#e23670",
  yellow: "#eab308",
  green: "#2eb88a",
  blue: "#2662d9",
} as const;
