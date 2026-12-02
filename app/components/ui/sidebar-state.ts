/**
 * The sidebar's open-or-collapsed preference (Issue #118), kept apart from
 * sidebar.tsx because that file is "use client": a server component that
 * imports from it gets client references, not values, and the (app) layout
 * reads this cookie on the server. Being a .ts sibling also keeps it in the
 * coverage denominator, which excludes every .tsx under components/ui.
 *
 * A cookie, not localStorage, because it changes the first paint's layout: the
 * server renders the sidebar the way it was left, so a collapsed one never
 * paints expanded and slides shut.
 */

export const SIDEBAR_COOKIE_NAME = "sidebar_state";

// A year, like txn-visible-columns (transaction-columns.ts). Upstream's is 7 days.
export const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/**
 * The cookie is user-controlled input to the server render, so only the exact
 * value the sidebar writes for "collapsed" collapses it. Anything else, a
 * missing cookie included, is expanded, as it was before the cookie was read.
 */
export function parseSidebarOpenCookie(value: string | undefined): boolean {
  return value !== "false";
}
