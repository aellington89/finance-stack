import { describe, it, expect } from "vitest";

import {
  SIDEBAR_COOKIE_MAX_AGE,
  SIDEBAR_COOKIE_NAME,
  parseSidebarOpenCookie,
} from "@/components/ui/sidebar-state";

// Issue #118. The cookie is user-controlled input to the server render, so only
// the exact value the sidebar writes for "collapsed" may collapse it.
describe("parseSidebarOpenCookie", () => {
  it("collapses only on the exact value false", () => {
    expect(parseSidebarOpenCookie("false")).toBe(false);
  });

  it("is open with no cookie, as before the cookie was read", () => {
    expect(parseSidebarOpenCookie(undefined)).toBe(true);
  });

  it.each(["", "true", "False", "FALSE", "0", "garbage", "false; x", " false"])(
    "is open for %j",
    (value) => {
      expect(parseSidebarOpenCookie(value)).toBe(true);
    }
  );
});

describe("the sidebar cookie", () => {
  it("keeps the name the sidebar has always written", () => {
    expect(SIDEBAR_COOKIE_NAME).toBe("sidebar_state");
  });

  it("lasts a year, like the transaction columns cookie", () => {
    expect(SIDEBAR_COOKIE_MAX_AGE).toBe(31_536_000);
  });
});
