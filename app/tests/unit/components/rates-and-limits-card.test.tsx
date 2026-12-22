import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { RatesAndLimitsCard } from "@/components/accounts/rates-and-limits-card";
import type { LiabilityTerms } from "@/lib/queries/liability-terms";

// Issue #608. All figures synthetic.

const EMPTY_TEXT = "No rates or limits yet. Add the APR and, for a card or line of credit, its limit.";

const renderCard = (terms: LiabilityTerms) => render(<RatesAndLimitsCard terms={terms} />);

/** Each term in force, by its label, as the card writes it. */
const inForceShown = () =>
  screen
    .getAllByRole("term")
    .map((term, i) => [term.textContent, screen.getAllByRole("definition")[i].textContent]);

const rows = () =>
  within(screen.getByRole("list", { name: "Rate and limit changes" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

describe("RatesAndLimitsCard", () => {
  it("shows the terms in force today, not the newest row's, and every change in the order given (AC1)", () => {
    renderCard({
      inForce: { apr: 21.99, creditLimit: 5000 },
      history: [
        { accountTermId: 12, effectiveOn: "2020-08-14", apr: 24.125, creditLimit: 7500.5 },
        { accountTermId: 10, effectiveOn: "2020-05-09", apr: 21.99, creditLimit: 5000 },
      ],
    });

    expect(screen.getByText("Rates and limits")).toBeInTheDocument();
    // getByRole matches a <ul>'s implicit role, so only the attribute shows
    // the role="list" Safari's VoiceOver needs.
    expect(screen.getByRole("list", { name: "Rate and limit changes" })).toHaveAttribute("role", "list");
    expect(inForceShown()).toEqual([
      ["APR", "21.99%"],
      ["Credit limit", "$5,000.00"],
    ]);
    expect(rows()).toEqual([
      "Aug 14, 2020APR 24.125% · Credit limit $7,500.50",
      "May 9, 2020APR 21.99% · Credit limit $5,000.00",
    ]);
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
  });

  it('writes an empty value as "Not set", and an APR of 0 as a rate (AC1)', () => {
    renderCard({
      inForce: { apr: 0, creditLimit: null },
      history: [
        { accountTermId: 11, effectiveOn: "2020-08-14", apr: 0, creditLimit: null },
        { accountTermId: 10, effectiveOn: "2020-05-09", apr: null, creditLimit: 5000 },
      ],
    });

    expect(inForceShown()).toEqual([
      ["APR", "0%"],
      ["Credit limit", "Not set"],
    ]);
    expect(rows()).toEqual([
      "Aug 14, 2020APR 0% · Credit limit Not set",
      "May 9, 2020APR Not set · Credit limit $5,000.00",
    ]);
  });

  it.each([
    { when: "both values were cleared", inForce: { apr: null, creditLimit: null } },
    { when: "no change is in force yet", inForce: null },
  ])("keeps the history, with nothing set, when $when (AC1)", ({ inForce }) => {
    renderCard({
      inForce,
      history: [{ accountTermId: 10, effectiveOn: "2020-05-09", apr: null, creditLimit: null }],
    });

    expect(inForceShown()).toEqual([
      ["APR", "Not set"],
      ["Credit limit", "Not set"],
    ]);
    expect(rows()).toHaveLength(1);
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
  });

  it("says there are none yet, in place of the terms and the list (AC2)", () => {
    renderCard({ inForce: null, history: [] });

    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
    expect(screen.queryByText("In force today")).not.toBeInTheDocument();
    expect(screen.queryByRole("term")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
