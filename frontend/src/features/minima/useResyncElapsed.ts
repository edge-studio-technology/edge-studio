import { useEffect, useState } from "react";
import type { MinimaResyncSummary } from "../../app/types";

/** "1m 5s" since the resync started; ticks every second while it runs and stops at its end. */
export function useResyncElapsed(resync: MinimaResyncSummary | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!resync?.busy) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resync?.busy]);
  if (!resync) return "0m 0s";
  const end = resync.busy ? now : Date.parse(resync.finishedAt ?? resync.updatedAt);
  const seconds = Math.max(0, Math.floor((end - Date.parse(resync.startedAt)) / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
