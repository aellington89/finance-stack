"use client";

import {
  createContext,
  startTransition,
  useContext,
  useOptimistic,
  type ReactNode,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";

const LatestAddressContext = createContext<{
  latest: URLSearchParams;
  setLatest: (params: URLSearchParams) => void;
} | null>(null);

/**
 * Lets the controls inside it keep each other's changes while one is loading
 * (Issue #560). `useSearchParams()` gives the address of the page shown until
 * the new one arrives, so an address built from it alone drops a change that's
 * still on its way.
 *
 * The router loads a page in a transition, so an optimistic value set in the
 * same one lasts exactly as long: until that page arrives, or the one that took
 * its place does. Then it's the page's own address again. Only `go()` sets it:
 * while a navigation of another kind loads, such as to another tab, a control
 * here still builds on the last change made here.
 */
export function LatestAddressProvider({ children }: { children: ReactNode }) {
  const [latest, setLatest] = useOptimistic<URLSearchParams>(useSearchParams());
  return <LatestAddressContext value={{ latest, setLatest }}>{children}</LatestAddressContext>;
}

/**
 * The address to build a control's change on, and `go()` to load the result.
 * `shown` is the page's own parameters, and `latest` the last ones asked for,
 * the same unless a page is loading. With no `LatestAddressProvider` around the
 * control, `latest` is always `shown`.
 */
export function useLatestAddress() {
  const router = useRouter();
  const shown: URLSearchParams = useSearchParams();
  const shared = useContext(LatestAddressContext);

  const go = (href: string, { replace = false, scroll }: { replace?: boolean; scroll: boolean }) =>
    startTransition(() => {
      shared?.setLatest(new URLSearchParams(href.split("?")[1]));
      if (replace) router.replace(href, { scroll });
      else router.push(href, { scroll });
    });

  return { shown, latest: shared?.latest ?? shown, go };
}
