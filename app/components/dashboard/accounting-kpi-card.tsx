import { cn } from "@/lib/utils";
import type { ChangeInfo } from "@/components/dashboard/accounting-change";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface AccountingKpiCardProps {
  title: string;
  value: string;
  subtitle?: string;
  change?: ChangeInfo;
  /** Which direction is "good" — "up" for income/investments, "down" for expenses */
  positiveDirection?: "up" | "down";
  className?: string;
}

/** The arrow and percent, "No change", or "—" where there's no percent. */
function ChangeFigure({
  change: { percent, direction },
  positiveDirection,
}: {
  change: ChangeInfo;
  positiveDirection: "up" | "down";
}) {
  // First, since a change from zero still has a direction (Issue #712).
  if (percent === null) return <span>—</span>;
  if (direction === "none") return <span className="font-medium">No change</span>;
  return (
    <span
      className={cn(
        "font-medium",
        direction === positiveDirection ? "text-green-500" : "text-red-500"
      )}
    >
      {direction === "down" ? "\u2193" : "\u2191"} {Math.abs(percent).toFixed(2)}%
    </span>
  );
}

export function AccountingKpiCard({
  title,
  value,
  subtitle,
  change,
  positiveDirection = "down",
  className,
}: AccountingKpiCardProps) {
  return (
    <Card className={cn("flex-1", className)}>
      <CardHeader>
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-3xl font-bold tabular-nums tracking-tight">
          {value}
        </p>
        {(subtitle || change) && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {subtitle && <span>{subtitle}</span>}
            {change && <ChangeFigure change={change} positiveDirection={positiveDirection} />}
            {change && <span>{change.label}</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
