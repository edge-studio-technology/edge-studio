import { useCallback, useEffect, useRef, useState } from "react";
import { loadFailureKind } from "./loyaltyFormat";
import type { LoadFailureKind } from "./loyaltyTypes";

type Reloads = { reload: () => void; refresh: () => void };
export type LoyaltyResource<T> =
  | ({ state: "loading" } & Reloads)
  | ({ state: "ready"; data: T } & Reloads)
  | ({ state: "failed"; failure: LoadFailureKind; error: unknown } & Reloads);

/**
 * Loads one part of an LP screen on its own (LP-06: one failed part never blanks the page). Only the newest request
 * updates the part. `key` changes reload it; `intervalMs` refreshes it quietly, keeping loaded data if a refresh fails.
 * `refreshOnFocus` also refreshes it quietly when the page is focused or shown again, and skips interval refreshes
 * while the page is hidden (FR-184).
 */
export function useLoyaltyResource<T>(
  load: () => Promise<T>,
  key: string,
  options: { enabled?: boolean; intervalMs?: number; refreshOnFocus?: boolean } = {},
): LoyaltyResource<T> {
  const { enabled = true, intervalMs, refreshOnFocus = false } = options;
  const [result, setResult] = useState<{ state: "loading" } | { state: "ready"; data: T } | { state: "failed"; failure: LoadFailureKind; error: unknown }>({ state: "loading" });
  const loadRef = useRef(load);
  loadRef.current = load;
  const latest = useRef(0);

  const run = useCallback(
    async (quiet: boolean) => {
      const request = ++latest.current;
      if (!quiet) setResult({ state: "loading" });
      try {
        const data = await loadRef.current();
        if (request === latest.current) setResult({ state: "ready", data });
      } catch (error) {
        if (request !== latest.current) return;
        // A failed quiet refresh keeps the last loaded data on screen.
        setResult((current) => (quiet && current.state === "ready" ? current : { state: "failed", failure: loadFailureKind(error), error }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for everything `load` depends on
    [key],
  );

  useEffect(() => {
    if (!enabled) return;
    void run(false);
    const refresh = () => {
      if (!refreshOnFocus || document.visibilityState !== "hidden") void run(true);
    };
    const timer = intervalMs ? window.setInterval(refresh, intervalMs) : undefined;
    if (refreshOnFocus) {
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
    }
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [run, enabled, intervalMs, refreshOnFocus]);

  const reload = useCallback(() => void run(false), [run]);
  // Re-reads without the loading state, for after an action changed the data.
  const refresh = useCallback(() => void run(true), [run]);
  return { ...result, reload, refresh } as LoyaltyResource<T>;
}
