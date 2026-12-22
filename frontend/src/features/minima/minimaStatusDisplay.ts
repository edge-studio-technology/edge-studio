import type { MinimaNodeStatus } from "../../app/types";

export const WAITING_FOR_NODE = "Waiting for node";

/** The node is expected not to answer yet, so missing values and RPC errors are not failures. */
export function isNodeComingUp(status: MinimaNodeStatus | null) {
  return !!status && !status.rpc.ok && (status.state === "starting" || status.state === "restarting");
}

export function hasDisplayMetrics(status: MinimaNodeStatus) {
  return (
    status.sync.block != null ||
    status.health.peerCount != null ||
    status.node.memoryRam != null
  );
}

export function isTransientMinimaRpcError(message: string | undefined) {
  if (!message) return false;
  return /fetch failed|temporarily unreachable|econnrefused|etimedout|socket hang up|aborted/i.test(message);
}

export function shouldShowMinimaRpcError(status: MinimaNodeStatus | null) {
  if (!status?.rpc.error || status.rpc.ok || isNodeComingUp(status)) return false;
  if (hasDisplayMetrics(status) && isTransientMinimaRpcError(status.rpc.error)) return false;
  return true;
}
