import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { vi, expect } from "vitest";

/**
 * Loads `ui` the way a browser does when the user is quicker than the page's
 * JavaScript: the server's HTML first, then `typed` (a selector to the text
 * put in it), and only then hydration. No event is fired for the text, because
 * React isn't listening yet and never hears about it.
 */
export function hydrateAfterTyping(ui: ReactElement, typed: Record<string, string>) {
  const container = document.createElement("div");
  container.innerHTML = renderToString(ui);
  document.body.appendChild(container);
  for (const [selector, text] of Object.entries(typed)) {
    container.querySelector<HTMLInputElement>(selector)!.value = text;
  }
  const onRecoverableError = vi.fn();
  const result = render(ui, { container, hydrate: true, onRecoverableError });
  // A mismatch would make React rebuild the form, and lose the text that way.
  expect(onRecoverableError).not.toHaveBeenCalled();
  return result;
}
