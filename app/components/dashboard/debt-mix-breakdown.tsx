import type { CSSProperties } from "react";
import type { DebtCostSummary } from "@/lib/queries/debt-metrics";
import type { LiabilityAllocationData } from "@/lib/queries/liabilities-drilldown";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { APR_BAND_META } from "@/components/dashboard/apr-bands";
import {
  buildDebtMixTiles,
  debtMixTileKey,
  type DebtMixTile,
} from "@/components/dashboard/debt-mix-tiles";
import { formatCurrency } from "@/lib/format/financial";

interface DebtMixBreakdownProps {
  data: LiabilityAllocationData;
  /**
   * The debt by APR (Issue #598), in the order to show it. Missing or empty,
   * the card has only its type tiles, with no headings.
   */
  bands?: DebtCostSummary["bands"];
}

/** One tile, and its segment of the group's bar. */
interface GroupTile {
  key: string;
  label: string;
  value: number;
  percent: number;
  fill: CSSProperties;
}

// The balance-transfer half of a split type (Issue #417) is drawn in the
// type's colour with light stripes over it, so it reads as part of the same
// type next to its revolving half. The label carries the distinction for
// anyone who cannot see the stripes; the pattern only repeats it.
const fillFor = (tile: DebtMixTile): CSSProperties =>
  tile.segment === "balance_transfer"
    ? {
        backgroundColor: tile.color,
        backgroundImage:
          "repeating-linear-gradient(135deg, transparent 0 3px, rgba(255, 255, 255, 0.5) 3px 5px)",
      }
    : { backgroundColor: tile.color };

// Static class strings only — Tailwind cannot purge dynamic class names.
// Capped at 5 columns on desktop; the tile count varies by deployment.
const typeColumns = (count: number): string => {
  switch (Math.min(count, 5)) {
    case 1:
      return "grid-cols-1";
    case 2:
      return "grid-cols-2";
    case 3:
      return "grid-cols-2 md:grid-cols-3";
    case 4:
      return "grid-cols-2 md:grid-cols-4";
    default:
      return "grid-cols-2 md:grid-cols-5";
  }
};

// Two columns until lg: at 768px, four leave a tile less room than "-$2,600.00"
// needs. Six bands, the most there are, make two rows of three.
const bandColumns = (count: number): string => {
  switch (count) {
    case 1:
      return "grid-cols-1";
    case 2:
      return "grid-cols-2";
    case 4:
      return "grid-cols-2 lg:grid-cols-4";
    case 5:
      return "grid-cols-2 lg:grid-cols-3 xl:grid-cols-5";
    default:
      return "grid-cols-2 lg:grid-cols-3";
  }
};

/** Tiles, a bar of their shares, and a total: by type or by APR, drawn alike. */
function TileGroup({
  heading,
  tiles,
  columns,
  testId,
  barLabel,
  totalLabel,
  total,
}: {
  heading?: string;
  tiles: GroupTile[];
  columns: string;
  /** Starts each tile's and segment's test id: `‹testId›-tile-‹key›`. */
  testId: string;
  barLabel: string;
  totalLabel: string;
  total: number;
}) {
  return (
    <div className="space-y-4">
      {heading && <h2 className="text-xs font-semibold">{heading}</h2>}
      <div className={`grid gap-3 ${columns}`}>
        {tiles.map((tile) => (
          <div
            key={tile.key}
            data-testid={`${testId}-tile-${tile.key}`}
            className="rounded-lg border p-3"
          >
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <div
                className="h-2 w-2 shrink-0 rounded-[2px]"
                style={tile.fill}
                aria-hidden
              />
              <span>{tile.label}</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums tracking-tight">
              {formatCurrency(tile.value)}
            </div>
            <div className="text-xs text-muted-foreground tabular-nums">
              {tile.percent.toFixed(1)}%
            </div>
          </div>
        ))}
      </div>

      <div
        className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={barLabel}
      >
        {tiles.map((tile) => {
          if (tile.percent <= 0) return null;
          return (
            <div
              key={tile.key}
              data-testid={`${testId}-bar-${tile.key}`}
              style={{
                width: `${tile.percent}%`,
                ...tile.fill,
              }}
              title={`${tile.label}: ${tile.percent.toFixed(1)}%`}
            />
          );
        })}
      </div>

      <div className="text-xs text-muted-foreground">
        {totalLabel}:{" "}
        <span className="font-medium tabular-nums text-foreground">
          {formatCurrency(total)}
        </span>
      </div>
    </div>
  );
}

export function DebtMixBreakdown({ data, bands = [] }: DebtMixBreakdownProps) {
  const tiles = buildDebtMixTiles(data);

  if (tiles.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Debt Mix</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-sm text-muted-foreground">
            No outstanding liabilities.
          </div>
        </CardContent>
      </Card>
    );
  }

  const hasBands = bands.length > 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">Debt Mix</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <TileGroup
          heading={hasBands ? "By type" : undefined}
          tiles={tiles.map((tile) => ({
            key: debtMixTileKey(tile),
            label: tile.accountTypeName,
            value: tile.value,
            percent: tile.percent,
            fill: fillFor(tile),
          }))}
          columns={typeColumns(tiles.length)}
          testId="debt-mix"
          barLabel="Debt mix distribution"
          totalLabel="Total"
          total={data.totalLiabilities}
        />
        {/* Amounts owed, shown negative to match the type tiles. The total can
            be larger than theirs, which subtracts a card in credit. */}
        {hasBands && (
          <TileGroup
            heading="By APR"
            tiles={bands.map((band) => ({
              key: band.key,
              label: APR_BAND_META[band.key].label,
              value: -band.owed,
              percent: band.percent,
              fill: { backgroundColor: APR_BAND_META[band.key].color },
            }))}
            columns={bandColumns(bands.length)}
            testId="apr-band"
            barLabel="Debt by APR distribution"
            totalLabel="Total debt"
            total={-bands.reduce((sum, band) => sum + band.owed, 0)}
          />
        )}
      </CardContent>
    </Card>
  );
}
