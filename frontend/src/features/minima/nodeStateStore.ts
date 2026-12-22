import { useSyncExternalStore } from "react";
import type { MinimaNodeState } from "../../app/types";

export type NodeStateSnapshot = { state: MinimaNodeState; checkedAt: string; resyncing: boolean };

let latest: NodeStateSnapshot | null = null;
const listeners = new Set<() => void>();

/**
 * Records a node state from any status poll; the newest check wins, so every view shows the same state. A poll that
 * does not report resyncs leaves the last known one in place.
 */
export function publishNodeState(update: Omit<NodeStateSnapshot, "resyncing"> & { resyncing?: boolean }) {
  const snapshot = { ...update, resyncing: update.resyncing ?? latest?.resyncing ?? false };
  if (latest && Date.parse(snapshot.checkedAt) < Date.parse(latest.checkedAt)) return;
  if (latest?.state === snapshot.state && latest.checkedAt === snapshot.checkedAt && latest.resyncing === snapshot.resyncing) return;
  latest = snapshot;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLatestNodeState() {
  return useSyncExternalStore(subscribe, () => latest);
}

/** Test hook: forgets the recorded state. */
export function resetNodeStateStore() {
  latest = null;
}
