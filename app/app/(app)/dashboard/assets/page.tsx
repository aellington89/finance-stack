import {
  getAssetAllocation,
  getAssetPerformance,
  getLiquidityBreakdown,
  getAssetTrendDecomposition,
} from "@/lib/queries/assets-drilldown";
import { AssetAllocationChart } from "@/components/charts/asset-allocation-chart";
import { AssetsTimeSeriesChart } from "@/components/charts/assets-timeseries-chart";
import { AssetPerformanceTable } from "@/components/dashboard/asset-performance-table";
import { LiquidityBreakdown } from "@/components/dashboard/liquidity-breakdown";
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

export const dynamic = "force-dynamic";

const formatCurrency = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(n);

export default async function AssetsDrilldownPage({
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
          title="Assets"
          subnav={<DrilldownTabs section="summary" />}
          filters={<DashboardDateRangeFilter basePath="/dashboard/assets" />}
        />
        <DateRangeError message={validation.error} />
      </div>
    );
  }

  const { dateFrom, dateTo } = getDateRangeFromParams(params);

  // An account with no balance yet isn't in the performance table until this
  // writes its first one, and the layout's call does not guarantee that
  // (Issue #408). See ensureTodayBalances().
  await ensureTodayBalances();

  const [allocation, performance, liquidity, decomposition] = await Promise.all(
    [
      getAssetAllocation(dateTo),
      getAssetPerformance(dateFrom, dateTo),
      getLiquidityBreakdown(dateTo),
      getAssetTrendDecomposition(dateFrom, dateTo),
    ]
  );

  return (
    <div className="space-y-6">
      <DashboardPageHeader
        title="Assets"
        subnav={<DrilldownTabs section="summary" />}
        filters={<DashboardDateRangeFilter basePath="/dashboard/assets" />}
      />

      <Card>
        <CardHeader>
          <CardTitle>Total Assets</CardTitle>
        </CardHeader>
        <CardContent>
          <span className="text-5xl font-bold tabular-nums tracking-tight">
            {formatCurrency(allocation.totalAssets)}
          </span>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-[500px]">
          <AssetAllocationChart data={allocation} />
        </div>
        <div className="h-[500px]">
          <AssetsTimeSeriesChart decomposition={decomposition} />
        </div>
      </div>

      <LiquidityBreakdown data={liquidity} />

      <AssetPerformanceTable data={performance} />
    </div>
  );
}
