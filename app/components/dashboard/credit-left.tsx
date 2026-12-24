import { CircleAlert } from "lucide-react";
import { formatCurrency } from "@/lib/format/financial";

/**
 * What is left of a credit limit, or how far over it the debt is (Issue #598).
 * Over the limit says so in words and an icon, not only in red, and no longer
 * says what is available.
 */
export function CreditLeft({ available, overBy }: { available: number; overBy: number }) {
  if (overBy > 0) {
    return (
      <span className="flex items-center gap-1 font-medium tabular-nums text-destructive">
        <CircleAlert className="size-4" aria-hidden="true" />
        <span>{`Over by ${formatCurrency(overBy)}`}</span>
      </span>
    );
  }
  return (
    <span className="tabular-nums text-muted-foreground">
      {`${formatCurrency(available)} available`}
    </span>
  );
}
