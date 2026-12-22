import { describe, it, expect } from "vitest";
import { lastChangeDate } from "@/components/accounts/liability-terms-view";

// Issue #608: the date a new change starts on, and the picker's max. The save
// refuses a change after the account's closed date or today.

describe("lastChangeDate", () => {
  it.each([
    ["an open account", null, "2026-12-21"],
    ["an account closed before today", "2026-03-09", "2026-03-09"],
    ["an account closed today", "2026-12-21", "2026-12-21"],
    ["an account with a closed date after today", "2027-01-05", "2026-12-21"],
  ])("gives %s its last date", (_, closedDate, expected) => {
    expect(lastChangeDate("2026-12-21", closedDate)).toBe(expected);
  });
});
