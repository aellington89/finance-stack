/**
 * An optional sign and "$", in either order, then digits with commas only
 * between groups of three, then at most two decimals. U+2212 is the minus sign
 * web pages and statements use.
 */
const AMOUNT =
  /^(?:([-+\u2212])\s*\$?|\$\s*([-+\u2212])?)?\s*([1-9]\d{0,2}(?:,\d{3})+|\d*)(?:\.(\d{0,2}))?$/;

/** What the schemas and `numeric(15,2)` hold before the point. */
const MAX_WHOLE_DIGITS = 13;

/**
 * A typed amount with two decimals, such as "1234.56" for "$1,234.56", or
 * `null` when the text isn't one US-format amount in full (Issue #624). It
 * never guesses: "10k", "7500,50", "(50.00)", and "1.005" are all `null`, so
 * the caller leaves them as typed and the action refuses them.
 */
export function readAmount(text: string): string | null {
  const match = AMOUNT.exec(text.trim());
  if (!match) return null;
  const [, signFirst, signAfterDollar, grouped, cents = ""] = match;
  const whole = grouped.replaceAll(",", "");
  if (whole + cents === "" || whole.length > MAX_WHOLE_DIGITS) return null;
  const sign = signFirst ?? signAfterDollar ?? "+";
  // Nothing to round at this size, and toFixed turns -0 into "0.00".
  return Number(`${sign === "+" ? "" : "-"}${whole || "0"}.${cents || "0"}`).toFixed(2);
}
