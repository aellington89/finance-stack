import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { vi, expect } from "vitest";

/**
 * The page before its JavaScript is ready: the server's HTML for `ui`, with
 * `typed` (a selector to the text put in it). No event is fired for the text,
 * because React isn't listening yet and never hears about it. A form submitted
 * now posts what `new FormData(form)` reads from it.
 */
export function typeBeforeHydration(ui: ReactElement, typed: Record<string, string>) {
  const container = document.createElement("div");
  container.innerHTML = renderToString(ui);
  for (const [selector, text] of Object.entries(typed)) {
    container.querySelector<HTMLInputElement>(selector)!.value = text;
  }
  return container;
}

/**
 * Loads `ui` the way a browser does when the user is quicker than the page's
 * JavaScript: `typeBeforeHydration()`, and only then hydration.
 */
export function hydrateAfterTyping(ui: ReactElement, typed: Record<string, string>) {
  const container = typeBeforeHydration(ui, typed);
  document.body.appendChild(container);
  const onRecoverableError = vi.fn();
  const result = render(ui, { container, hydrate: true, onRecoverableError });
  // A mismatch would make React rebuild the form, and lose the text that way.
  expect(onRecoverableError).not.toHaveBeenCalled();
  return result;
}
