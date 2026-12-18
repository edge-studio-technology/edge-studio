import { useCallback, useEffect, useRef, useState } from "react";
import { loadFailureKind } from "./loyaltyFormat";
import type { LoadFailureKind } from "./loyaltyTypes";

export type LoyaltyResource<T> =
  | { state: "loading"; reload: () => void }
  | { state: "ready"; data: T; reload: () => void }
  | { state: "failed"; failure: LoadFailureKind; error: unknown; reload: () => void };

/**
 * Loads one part of an LP screen on its own (LP-06: one failed part never blanks the page). Only the newest request
 * updates the part. `key` changes reload it; `intervalMs` refreshes it quietly, keeping loaded data if a refresh fails.
 */
export function useLoyaltyResource<T>(load: () => Promise<T>, key: string, options: { enabled?: boolean; intervalMs?: number } = {}): LoyaltyResource<T> {
  const { enabled = true, intervalMs } = options;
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
    if (!intervalMs) return;
    const timer = window.setInterval(() => void run(true), intervalMs);
    return () => window.clearInterval(timer);
  }, [run, enabled, intervalMs]);

  const reload = useCallback(() => void run(false), [run]);
  return { ...result, reload } as LoyaltyResource<T>;
}
