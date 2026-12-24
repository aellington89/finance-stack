import type { AprBandKey } from "@/lib/queries/debt-metrics";

/**
 * Each APR band's name and color (Issue #598). The colors are one blue ramp,
 * light to dark as the rate rises, so they show an order without rating it,
 * and gray for debt with no APR. They aren't the type tiles' palette, where a
 * hue means an account type.
 */
export const APR_BAND_META: Record<AprBandKey, { label: string; color: string }> = {
  zero: { label: "0%", color: "#84b9f3" },
  under_5: { label: "Under 5%", color: "#5a9fe8" },
  "5_to_10": { label: "5% to 10%", color: "#3583d6" },
  "10_to_20": { label: "10% to 20%", color: "#1f68b8" },
  "20_and_over": { label: "20% and over", color: "#1a4f91" },
  not_set: { label: "Not set", color: "#8a8a8a" },
};
