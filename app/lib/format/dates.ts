import { format } from "date-fns";

/**
 * Parses a `YYYY-MM-DD` column value as *local* midnight.
 *
 * The appended `T00:00:00` is the whole point and is not decoration: a bare
 * `new Date("2026-04-19")` is parsed as UTC midnight, which renders as the
 * previous day for every viewer west of Greenwich. Every chart axis in the app
 * reads dates this way.
 *
 * Was two copies (`parseDate`) before Issue #296.
 */
export const parseChartDate = (dateStr: string): Date =>
  new Date(dateStr + "T00:00:00");

/**
 * The short axis label — "Apr 19". Was four identical copies (`formatDate`).
 */
export const formatAxisDate = (dateStr: string): string =>
  format(parseChartDate(dateStr), "MMM d");

/**
 * The long form — "Apr 19, 2027" — for a date that may be years out, such as
 * a balance-transfer promo's end date (Issue #417).
 */
export const formatLongDate = (dateStr: string): string =>
  format(parseChartDate(dateStr), "MMM d, yyyy");

/**
 * The month and year — "November 2026" — for a month-start date, such as the
 * month a budget's cap started (Issue #542).
 */
export const formatMonthYear = (dateStr: string): string =>
  format(parseChartDate(dateStr), "MMMM yyyy");

/**
 * The month alone — "January" — where the year is said once for a span, as in
 * "January–December 2026" (Issue #560).
 */
export const formatMonthName = (dateStr: string): string =>
  format(parseChartDate(dateStr), "MMMM");
