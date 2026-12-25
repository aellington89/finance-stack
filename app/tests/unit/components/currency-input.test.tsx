import { describe, it, expect } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CurrencyInput } from "@/components/ui/currency-input";

// Issue #624. What readAmount() reads is in tests/unit/lib/forms/amount.test.ts.

function Field() {
  const [value, setValue] = useState("");
  return <CurrencyInput aria-label="Amount" value={value} onChange={setValue} />;
}

describe("CurrencyInput on losing focus", () => {
  it.each([
    ["rewrites an amount with two decimals", "$1,234.56", "1234.56"],
    ["leaves what it can't read as typed", "10k", "10k"],
    ["leaves an empty field empty", "", ""],
  ])("%s", async (_, text, shown) => {
    const user = userEvent.setup();
    render(<Field />);
    const field = screen.getByLabelText("Amount");

    await user.click(field);
    if (text) await user.keyboard(text);
    expect(field).toHaveValue(text);
    await user.tab();

    expect(field).not.toHaveFocus();
    expect(field).toHaveValue(shown);
  });
});
