import {
  getDebtServiceSummary,
  getDebtWaterfall,
  getLiabilityAllocation,
  getLiabilityPerformance,
  getLiabilityTrendDecomposition,
} from "@/lib/queries/liabilities-drilldown";
import { getActiveBalanceTransfers } from "@/lib/queries/balance-transfers";
import { getCreditUtilization, getDebtCost } from "@/lib/queries/debt-cost";
import { LiabilityAllocationChart } from "@/components/charts/liability-allocation-chart";
import { LiabilitiesTimeSeriesChart } from "@/components/charts/liabilities-timeseries-chart";
import { DebtWaterfallChart } from "@/components/charts/debt-waterfall-chart";
import { DebtCostCards } from "@/components/dashboard/debt-cost-cards";
import { DebtMixBreakdown } from "@/components/dashboard/debt-mix-breakdown";
import { CreditLinesCard } from "@/components/dashboard/credit-lines-card";
import { BalanceTransferTracker } from "@/components/dashboard/balance-transfer-tracker";
import { DebtServiceSummary } from "@/components/dashboard/debt-service-summary";
import { TrendIcon } from "@/components/dashboard/signed-change";
import { LiabilityPerformanceTable } from "@/components/dashboard/liability-performance-table";
import { DrilldownTabs } from "@/components/dashboard/drilldown-tabs";
import { DashboardDateRangeFilter } from "@/components/dashboard/date-range-filter";
import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { DateRangeError } from "@/components/dashboard/date-range-error";
import { getDateRangeFromParams } from "@/lib/queries/date-range";
import { ensureTodayBalances } from "@/lib/queries/rebuild-balance";
import { validateDateRange } from "@/lib/validations/date-range";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { amountColorClass, signedCurrency } from "@/lib/format/financial";

export const dynamic = "force-dynamic";

const formatCurrency = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(n);

export default async function LiabilitiesDrilldownPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;

  const validation = validateDateRange(params);
  if (!validation.ok) {
    return (
      <div className="space-y-6">
        <DashboardPageHeader
          title="Liabilities"
          subnav={<DrilldownTabs section="summary" />}
          filters={<DashboardDateRangeFilter basePath="/dashboard/liabilities" />}
        />
        <DateRangeError message={validation.error} />
      </div>
    );
  }

  const { dateFrom, dateTo } = getDateRangeFromParams(params);

  // A new card has no balance, so its limit isn't in the available credit, until
  // this writes its first one, and the layout's call does not guarantee that
  // (Issue #408). See ensureTodayBalances().
  await ensureTodayBalances();

  const [
    allocation,
    performance,
    decomposition,
    debtService,
    waterfall,
    balanceTransfers,
    debtCost,
    utilization,
  ] = await Promise.all([
    getLiabilityAllocation(dateTo),
    getLiabilityPerformance(dateFrom, dateTo),
    getLiabilityTrendDecomposition(dateFrom, dateTo),
    getDebtServiceSummary(dateFrom, dateTo),
    getDebtWaterfall(dateFrom, dateTo),
    getActiveBalanceTransfers(dateFrom, dateTo),
    getDebtCost(dateFrom, dateTo),
    getCreditUtilization(dateTo),
  ]);

  return (
    <div className="space-y-6">
      <DashboardPageHeader
        title="Liabilities"
        subnav={<DrilldownTabs section="summary" />}
        filters={<DashboardDateRangeFilter basePath="/dashboard/liabilities" />}
      />

      <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader>
            <CardTitle>Total Liabilities</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-5xl font-bold tabular-nums tracking-tight">
              {formatCurrency(allocation.totalLiabilities)}
            </span>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Current Liabilities</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-5xl font-bold tabular-nums tracking-tight">
              {formatCurrency(allocation.currentLiabilities)}
            </span>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Long-term Liabilities</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-5xl font-bold tabular-nums tracking-tight">
              {formatCurrency(allocation.nonCurrentLiabilities)}
            </span>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            {/* The direction icon sits in the title row, not beside the
                figure: at text-5xl in a quarter-width card there is no room
                for it on the figure's line (Issue #144). */}
            <CardTitle className="flex items-center justify-between">
              <span>Period Change</span>
              <TrendIcon value={performance.totalChange} className="size-5" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <span
              className={`text-5xl font-bold tabular-nums tracking-tight ${amountColorClass(performance.totalChange)}`}
            >
              {signedCurrency(performance.totalChange)}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* This row, By APR in Debt Mix, Cards and lines, and the APRs in the
          performance table show only what recorded rates and limits give them
          (Issue #598), so the page is unchanged for anyone without any. */}
      <DebtCostCards cost={debtCost} utilization={utilization} />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-[500px]">
          <LiabilityAllocationChart data={allocation} />
        </div>
        <div className="h-[500px]">
          <LiabilitiesTimeSeriesChart decomposition={decomposition} />
        </div>
      </div>

      <DebtMixBreakdown data={allocation} bands={debtCost?.bands} />

      <CreditLinesCard lines={utilization?.lines ?? []} />

      {/* Only when a promo is active on the range's end date (Issue #417), so
          the page is unchanged for anyone without a balance transfer. */}
      {balanceTransfers.length > 0 && (
        <BalanceTransferTracker rows={balanceTransfers} />
      )}

      <div className="h-[400px]">
        <DebtWaterfallChart data={waterfall} />
      </div>

      <DebtServiceSummary data={debtService} />

      <LiabilityPerformanceTable data={performance} aprs={debtCost?.accounts} />
    </div>
  );
}
