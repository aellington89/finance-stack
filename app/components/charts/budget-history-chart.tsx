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
  useChartWidth,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from "recharts";
import {
  describeMonth,
  isOver,
  periodSwitches,
  type BudgetChartMonth,
} from "@/components/accounting/budget-chart-view";
import { PERIOD_LABELS } from "@/components/accounting/budget-view";
import {
  BUDGET_CHART_COLORS,
  capLinePath,
  switchLabelSide,
} from "@/components/charts/budget-cap-line";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { formatMonthYear, parseChartDate } from "@/lib/format/dates";
import { formatCurrencyCompact } from "@/lib/format/financial";

const chartConfig: ChartConfig = {
  spent: { label: "Spent", color: BUDGET_CHART_COLORS.spent },
};

/** The alert icon's size, unless its bar is narrower, and its gap above the bar. */
const ICON_SIZE = 16;
const ICON_GAP = 4;

/**
 * A period switch's row above the plot and the icons, and its label's distance
 * from its line. The widest label, "Monthly from May 2030", is 125 px at 11 px,
 * which just fits half of the narrowest chart (256 px, on a 320 px screen).
 */
const SWITCH_ROW = 14;
const SWITCH_LABEL_GAP = 3;

/** At 5:2 alone, a phone's chart is about 125 px tall, axis included. */
const MIN_HEIGHT = 224;

const MARGIN = {
  // Room for the icon over a bar that reaches the top tick. Each switch adds a row.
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
 * with no budget has no bar and no cap line. A labeled line stands where the
 * budget turned from monthly to yearly or back. The figures and their words are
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
  const switches = periodSwitches(months);
  const switchRows = SWITCH_ROW * switches.length;

  return (
    // w-0 min-w-full: through the aspect ratio, the minimum height would also be a
    // minimum width, 560 px or more, and widen the page beside an open sidebar.
    <div className="w-0 min-w-full">
      <ChartContainer
        config={chartConfig}
        className="aspect-[5/2] w-full"
        style={{ minHeight: MIN_HEIGHT + switchRows }}
      >
        <BarChart
          data={data}
          margin={{ ...MARGIN, top: MARGIN.top + switchRows }}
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
          {/* filterNull={false}, or a month with no budget has no tooltip. The highlight
              has no outline, which would fill the gaps in a period switch's dashes. */}
          <ChartTooltip
            filterNull={false}
            cursor={{ stroke: "none" }}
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
          <PeriodSwitches switches={switches} />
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

/**
 * A dashed line before the first month of each new period, from its label's row
 * down to the axis. Not a `<ReferenceLine>`, whose label sits inside the plot,
 * over the icons. The rows keep labels apart, and every line is drawn before any
 * label, whose outline then clears a neighbor's line behind it. The layer puts
 * them over the tooltip's highlight, which covers the line from the months beside
 * it, and under the bars and the cap line.
 */
function PeriodSwitches({ switches }: { switches: ReturnType<typeof periodSwitches> }) {
  const x = useXAxisScale();
  const plot = usePlotArea();
  const chartWidth = useChartWidth();
  if (x === undefined || plot === undefined || chartWidth === undefined) return null;
  // A redraw with other months uses the old scale once, which can't place them.
  const marks = switches.flatMap(({ month, period }, row) => {
    const start = x(month, { position: "start" });
    if (start === undefined) return [];
    const label = `${PERIOD_LABELS[period]} from ${formatTick(month)}`;
    return [{ month, label, start, top: row * SWITCH_ROW, side: switchLabelSide(start, chartWidth) }];
  });
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.cursorRectangle + 1}>
      {marks.map(({ month, start, top }) => (
        <line
          key={month}
          x1={start}
          x2={start}
          y1={top}
          y2={plot.y + plot.height}
          stroke={BUDGET_CHART_COLORS.switchLine}
          strokeDasharray="4 3"
        />
      ))}
      {marks.map(({ month, label, start, top, side }) => (
        <text
          key={month}
          x={side === "left" ? start - SWITCH_LABEL_GAP : start + SWITCH_LABEL_GAP}
          y={top + SWITCH_ROW - 3}
          textAnchor={side === "left" ? "end" : "start"}
          fontSize={11}
          fill="var(--foreground)"
          stroke="var(--card)"
          strokeWidth={4}
          paintOrder="stroke"
        >
          {label}
        </text>
      ))}
    </ZIndexLayer>
  );
}

/** A month in words, boxed as `ChartTooltipContent` boxes the other charts'. */
function MonthTooltip({ entry }: { entry: BudgetChartMonth | undefined }) {
  if (entry === undefined) return null;
  const { figures, over } = describeMonth(entry);
  return (
    <div className="grid min-w-32 gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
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
        {/* The bar's color too: over a long span the icons shrink to a few pixels. */}
        <span
          className="size-2 shrink-0 rounded-[2px]"
          style={{ backgroundColor: BUDGET_CHART_COLORS.over }}
        />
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
