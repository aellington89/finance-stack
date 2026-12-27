"use client";

import { useState } from "react";
import { format } from "date-fns";
import { CircleAlert } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  DefaultZIndexes,
  LabelList,
  Line,
  XAxis,
  YAxis,
  ZIndexLayer,
  useXAxisScale,
  useYAxisScale,
} from "recharts";
import {
  describeMonth,
  isOver,
  type BudgetChartMonth,
} from "@/components/accounting/budget-chart-view";
import { BUDGET_CHART_COLORS, capLinePath } from "@/components/charts/budget-cap-line";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { formatMonthYear, parseChartDate } from "@/lib/format/dates";
import { formatCurrencyCompact } from "@/lib/format/financial";

const chartConfig: ChartConfig = {
  spent: { label: "Spent", color: BUDGET_CHART_COLORS.spent },
};

/** The alert icon's size, unless its bar is narrower, and its gap above the bar. */
const ICON_SIZE = 16;
const ICON_GAP = 4;

const MARGIN = {
  // Room for the icon over a bar that reaches the top tick.
  top: 24,
  // Half of the last month's label, which is centered on a column that can be
  // a few pixels wide.
  right: 32,
  bottom: 0,
  left: 8,
};

const formatTick = (month: string) => format(parseChartDate(`${month}-01`), "MMM yyyy");

const toBars = (months: BudgetChartMonth[]) =>
  months.map((entry) => ({
    ...entry,
    fill: isOver(entry) ? BUDGET_CHART_COLORS.over : BUDGET_CHART_COLORS.spent,
  }));

interface BudgetHistoryChartProps {
  /** The category's name. */
  category: string;
  /** Its months, gaps included (`budgetChartMonths()`). */
  months: BudgetChartMonth[];
}

/**
 * One budget's spending against its cap, a bar per month (Issue #560). A month
 * past its cap has a red bar with the gauges' alert icon over it, and a month
 * with no budget has no bar and no cap line. The figures and their words are
 * worked out in `budget-chart-view.ts` and the cap line in `budget-cap-line.ts`,
 * which are tested without drawing a chart. The card around it has the table.
 *
 * `isAnimationActive` is left unset on purpose: its default honors reduced
 * motion.
 */
export function BudgetHistoryChart({ category, months }: BudgetHistoryChartProps) {
  // Recharts restarts the bars' animation for a new array, hiding the icons until
  // it ends, and the server sends a new one each time the page renders. So the old
  // array is kept until a value in it changes.
  const [data, setData] = useState(() => toBars(months));
  const next = toBars(months);
  if (JSON.stringify(next) !== JSON.stringify(data)) setData(next);

  return (
    <div>
      {/* At 5:2 alone, a phone's chart is about 125 px tall, axis included. */}
      <ChartContainer config={chartConfig} className="aspect-[5/2] min-h-56 w-full">
        <BarChart
          data={data}
          margin={MARGIN}
          title="Month by month"
          desc={`Bar chart of spending on ${category} against its cap, one bar per month. The table after it lists every month.`}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="month"
            tickFormatter={formatTick}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={32}
          />
          <YAxis
            tickFormatter={formatCurrencyCompact}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            width={60}
            domain={[0, "auto"]}
            includeHidden
          />
          {/* filterNull={false}, or a month with no budget has no tooltip. */}
          <ChartTooltip
            filterNull={false}
            content={({ active, payload }) => (
              <MonthTooltip entry={active ? payload[0]?.payload : undefined} />
            )}
          />
          <Bar dataKey="spent" radius={[4, 4, 0, 0]}>
            {/* The label's own value, not months[index]: a redraw with fewer months
                first draws the old bars' labels once more. */}
            <LabelList
              dataKey="overBy"
              content={({ x, y, width, value }) =>
                Number(value) > 0 ? (
                  <OverIcon x={Number(x)} y={Number(y)} width={Number(width)} />
                ) : null
              }
            />
          </Bar>
          {/* Draws nothing: it keeps the cap inside the y-axis (includeHidden). */}
          <Line dataKey="cap" hide />
          <CapLine months={months} />
        </BarChart>
      </ChartContainer>
      <Legend />
    </div>
  );
}

/** The alert icon over a bar; `x`, `y` and `width` are the bar's. */
function OverIcon({ x, y, width }: { x: number; y: number; width: number }) {
  // No wider than its bar, or neighbors' icons overlap over a long span.
  const size = Math.min(ICON_SIZE, width);
  return (
    <CircleAlert
      x={x + (width - size) / 2}
      y={y - size - ICON_GAP}
      width={size}
      height={size}
      color={BUDGET_CHART_COLORS.over}
      aria-hidden="true"
    />
  );
}

/**
 * The cap in each month, with its outline under it. Not a stepped `<Line>`,
 * which stops at the middle of the first and last columns and draws nothing for
 * a lone month. The layer puts it over the bars, which recharts draws in their
 * own.
 */
function CapLine({ months }: { months: BudgetChartMonth[] }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  if (x === undefined || y === undefined) return null;
  const path = capLinePath(months, x, y);
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.line}>
      <path d={path} fill="none" stroke={BUDGET_CHART_COLORS.capOutline} strokeWidth={4} />
      <path d={path} fill="none" stroke={BUDGET_CHART_COLORS.cap} strokeWidth={2} />
    </ZIndexLayer>
  );
}

/** A month in words, boxed as `ChartTooltipContent` boxes the other charts'. */
function MonthTooltip({ entry }: { entry: BudgetChartMonth | undefined }) {
  if (entry === undefined) return null;
  const { figures, over } = describeMonth(entry);
  return (
    <div className="grid gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <p className="font-bold">{formatMonthYear(`${entry.month}-01`)}</p>
      <p className="tabular-nums">{figures}</p>
      {over !== null && <p className="font-medium tabular-nums text-destructive">{over}</p>}
    </div>
  );
}

/** What the three marks are. Not buttons, as other charts' are: each needs the others. */
function Legend() {
  return (
    <ul role="list" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-3 text-xs">
      <li className="flex items-center gap-1.5">
        <span
          className="size-2 shrink-0 rounded-[2px]"
          style={{ backgroundColor: BUDGET_CHART_COLORS.spent }}
        />
        Spent
      </li>
      <li className="flex items-center gap-1.5">
        <span
          className="h-0.5 w-4 shrink-0"
          style={{ backgroundColor: BUDGET_CHART_COLORS.cap }}
        />
        Cap
      </li>
      <li className="flex items-center gap-1.5">
        <CircleAlert
          className="size-3.5 shrink-0"
          color={BUDGET_CHART_COLORS.over}
          aria-hidden="true"
        />
        Over its cap
      </li>
    </ul>
  );
}
