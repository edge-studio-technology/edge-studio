import { useSyncExternalStore } from "react";
import type { MinimaNodeState } from "../../app/types";

export type NodeStateSnapshot = { state: MinimaNodeState; checkedAt: string };

let latest: NodeStateSnapshot | null = null;
const listeners = new Set<() => void>();

/** Records a node state from any status poll; the newest check wins, so every view shows the same state. */
export function publishNodeState(snapshot: NodeStateSnapshot) {
  if (latest && Date.parse(snapshot.checkedAt) < Date.parse(latest.checkedAt)) return;
  if (latest?.state === snapshot.state && latest.checkedAt === snapshot.checkedAt) return;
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
