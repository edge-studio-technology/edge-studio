import { getSetting, saveSetting } from "../settings/settings.repository.js";
import { getMinimaContainerStats, getMinimaStorageInfo } from "./minima.docker.js";
import {
  beginMinimaOperation,
  buildMinimaMonitoring,
  endMinimaOperation,
  isMinimaOperationInProgress
} from "./minima-monitoring.js";
import {
  deriveSyncStatus,
  normalizePeerslist,
  parseBlockCommandResponse,
  parsePeersListResponse,
  parsePeersResponse,
  parseStatusResponse
} from "./minima.parse.js";
import { fetchMinimaStatus, runMinimaPathCommand } from "./minima.rpc.js";
import { env } from "../../config/env.js";
import {
  getMinimaNodeRestartBaseline,
  inspectMinimaNodeProcess,
  restartMinimaNodeProcess,
  startMinimaNodeProcess,
  waitForMinimaNodeRestart,
  type MinimaNodeProcess,
  type MinimaNodeRestartBaseline
} from "./minima.node-process.js";
import { normalizeMinimaRpcError } from "./minima.errors.js";
import type { MinimaNodeState, MinimaNodeStatus, MinimaResyncTrigger } from "./minima.types.js";
import { reserveMinimaMutation, getMinimaResyncSummary, startMinimaResync } from "./minima-resync.service.js";

const megammrHostSetting = "minima_megammr_host";
const defaultMegammrHost = "megammr.minima.global:9001";

export function getMinimaConfig() {
  const storedMegammrHost = getSetting(megammrHostSetting).trim();
  return {
    megammrHost: storedMegammrHost || defaultMegammrHost,
    megammrHostSource: storedMegammrHost ? ("database" as const) : ("default" as const)
  };
}

export function saveMinimaConfig({ megammrHost }: { megammrHost: string }) {
  const trimmedMegammrHost = megammrHost.trim();
  if (!trimmedMegammrHost) throw new Error("megammrHost is required");
  saveSetting(megammrHostSetting, trimmedMegammrHost);
  return getMinimaConfig();
}

function isNodeStopped(container: { state: string } | null, nodeProcess: MinimaNodeProcess | null) {
  return (!!container && container.state !== "running") || (!!nodeProcess && !nodeProcess.running);
}

// Minima takes a while to load its databases before RPC answers; until then a fresh process is starting, not failing.
const NODE_STARTUP_GRACE_MS = 5 * 60 * 1000;

function isNodeStarting(nodeProcess: MinimaNodeProcess | null) {
  return !!nodeProcess?.running && Date.now() - Date.parse(nodeProcess.startedAt) < NODE_STARTUP_GRACE_MS;
}

// A node that has just started reports the last block it saw before it stopped until it has caught up with its peers.
const NODE_CATCH_UP_GRACE_MS = 10 * 60 * 1000;

function isNodeCatchingUp(nodeProcess: MinimaNodeProcess | null) {
  return !!nodeProcess?.running && Date.now() - Date.parse(nodeProcess.startedAt) < NODE_CATCH_UP_GRACE_MS;
}

function deriveNodeState(
  stopped: boolean,
  rpcReachable: boolean,
  rpcOk: boolean
): MinimaNodeState {
  if (stopped) return "stopped";
  if (!rpcReachable || !rpcOk) return "error";
  return "running";
}

function applyOperationOverride(state: MinimaNodeState): MinimaNodeState {
  if (getMinimaResyncSummary()?.busy) return state === "running" ? state : "restarting";
  if (state === "running") {
    endMinimaOperation();
    return state;
  }
  return isMinimaOperationInProgress() ? "restarting" : state;
}

function describeNodeProcess(nodeProcess: MinimaNodeProcess | null) {
  return nodeProcess ? { running: nodeProcess.running, startedAt: nodeProcess.startedAt, restartCount: nodeProcess.restartCount } : null;
}

function emptyNodeStatusFields() {
  return {
    sync: { synced: null, status: "unavailable" as const, block: null, blockTime: null, blockAgeSeconds: null },
    health: { peerCount: null, peersKnown: null },
    node: { memoryRam: null, memoryDisk: null }
  };
}

export async function getMinimaNodeStatus(): Promise<MinimaNodeStatus> {
  const checkedAt = new Date().toISOString();
  const config = getMinimaConfig();

  const desktop = env.platform === "desktop";
  const [containerStats, nodeProcess, rpcResult] = await Promise.all([
    desktop ? null : getMinimaContainerStats().catch(() => null),
    desktop ? inspectMinimaNodeProcess() : null,
    fetchMinimaStatus().catch((error) => ({
      failed: true as const,
      error: normalizeMinimaRpcError(error instanceof Error ? error.message : "Unknown error")
    }))
  ]);

  if ("failed" in rpcResult) {
    const stopped = isNodeStopped(containerStats, nodeProcess);
    const starting = !stopped && isNodeStarting(desktop ? nodeProcess : await inspectMinimaNodeProcess().catch(() => null));
    const state = applyOperationOverride(stopped ? "stopped" : starting ? "starting" : "error");
    const empty = emptyNodeStatusFields();
    const status = {
      checkedAt,
      state,
      container: containerStats
        ? {
            state: containerStats.state,
            status: containerStats.status,
            cpuPercent: containerStats.cpuPercent,
            metricsPending: containerStats.metricsPending,
            metricsObservedAt: containerStats.metricsObservedAt,
            memory: containerStats.memory
          }
        : null,
      nodeProcess: describeNodeProcess(nodeProcess),
      rpc: { ok: false, error: rpcResult.error },
      ...empty,
      storage: getMinimaStorageInfo(containerStats?.containerDisk),
      config
    };
    return { ...status, monitoring: buildMinimaMonitoring(status), resync: getMinimaResyncSummary() };
  }

  const parsed = parseStatusResponse(rpcResult.body);
  let { block, blockTime, blockAgeSeconds } = parsed;
  let peerCount = parsed.peerCount;
  let peersKnown: number | null = null;

  if (blockAgeSeconds === null && parsed.rpcOk && block !== null) {
    try {
      const blockResult = await runMinimaPathCommand("block");
      const blockParsed = parseBlockCommandResponse(blockResult.body);
      if (blockParsed.blockAgeSeconds !== null) {
        blockTime = blockParsed.blockTime;
        blockAgeSeconds = blockParsed.blockAgeSeconds;
      }
      if (block === null && blockParsed.block !== null) block = blockParsed.block;
    } catch {
      // Keep status-derived values only.
    }
  }

  if (peerCount === null && parsed.rpcOk) {
    try {
      const peersResult = await runMinimaPathCommand("peers");
      peersKnown = parsePeersResponse(peersResult.body);
      if (peerCount === null) peerCount = peersKnown;
    } catch {
      peersKnown = null;
    }
  }

  let sync: { status: MinimaNodeStatus["sync"]["status"]; synced: boolean | null } = deriveSyncStatus({ rpcOk: parsed.rpcOk, blockAgeSeconds });
  if (sync.status === "stale" && isNodeCatchingUp(desktop ? nodeProcess : await inspectMinimaNodeProcess().catch(() => null))) {
    sync = { status: "syncing", synced: false };
  }
  const synced = sync.synced;
  const syncStatus = sync.status;

  const rpcReachable = rpcResult.ok;
  const state = applyOperationOverride(deriveNodeState(isNodeStopped(containerStats, nodeProcess), rpcReachable, parsed.rpcOk));

  const status = {
    checkedAt,
    state,
    container: containerStats
      ? {
          state: containerStats.state,
          status: containerStats.status,
          cpuPercent: containerStats.cpuPercent,
          metricsPending: containerStats.metricsPending,
          metricsObservedAt: containerStats.metricsObservedAt,
          memory: containerStats.memory
        }
      : null,
    nodeProcess: describeNodeProcess(nodeProcess),
    rpc: {
      ok: rpcReachable && parsed.rpcOk,
      error: !rpcReachable ? `HTTP ${rpcResult.status}` : parsed.rpcOk ? undefined : "Minima RPC returned status: false",
      raw: rpcResult.body
    },
    sync: {
      synced,
      status: syncStatus,
      block,
      blockTime,
      blockAgeSeconds
    },
    health: { peerCount, peersKnown },
    node: {
      memoryRam: parsed.nodeMemory.ram,
      memoryDisk: parsed.nodeMemory.disk
    },
    storage: getMinimaStorageInfo(containerStats?.containerDisk, {
      dataPath: parsed.dataPath,
      chainDataDisk: parsed.nodeMemory.disk
    }),
    config
  };

  return { ...status, monitoring: buildMinimaMonitoring(status), resync: getMinimaResyncSummary() };
}

export async function resyncMegammr(trigger: MinimaResyncTrigger = "manual", userId?: string | null) {
  const { megammrHost } = getMinimaConfig();
  return startMinimaResync(megammrHost, trigger, userId);
}

export async function getMinimaPeers() {
  const result = await runMinimaPathCommand("peers");
  const parsed = parsePeersListResponse(result.body);
  return {
    ok: result.ok && parsed.count !== null,
    command: result.command,
    count: parsed.count,
    peers: parsed.peers,
    body: result.body
  };
}

export async function addMinimaPeers(peerslist: string) {
  const normalized = normalizePeerslist(peerslist);
  const command = `peers action:addpeers peerslist:${normalized}`;
  return runMinimaPathCommand(command);
}

const autoRestartSetting = "minima_auto_restart_enabled";

// Checked by minima-backup-scheduler.service.ts's nightly tick, not a standalone timer —
// see the "reuse the scheduler" note there.
export function getAutoRestartEnabled() {
  return getSetting(autoRestartSetting) === "true";
}

export function setAutoRestartEnabled(enabled: boolean) {
  saveSetting(autoRestartSetting, enabled ? "true" : "false");
  return { autoRestartEnabled: enabled };
}

// See docs/adr/0001-minima-graceful-node-restart.md for why this is 5 minutes, not seconds.
const MINIMA_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 5 * 60 * 1000;
const MINIMA_GRACEFUL_SHUTDOWN_POLL_MS = 1000;

async function performGracefulRestart(baseline: MinimaNodeRestartBaseline, compact: boolean) {
  try {
    // `quit` has no dedicated console catalog entry (see .claude/rules/minima.md) — narrow,
    // wrapped internal use only, never a raw whitelist-able console command.
    // Compacting keeps the old node busy for tens of seconds; see docs/adr/0001-minima-graceful-node-restart.md.
    await runMinimaPathCommand(compact ? "quit compact:true" : "quit", 5000);
  } catch {
    // Expected: the node closes the RPC connection as part of shutting down.
  }

  const cycled = await waitForMinimaNodeRestart(
    baseline,
    MINIMA_GRACEFUL_SHUTDOWN_TIMEOUT_MS,
    MINIMA_GRACEFUL_SHUTDOWN_POLL_MS
  );

  if (cycled) {
    // Idempotent confirmation — `unless-stopped` (or the desktop app) has typically already relaunched it.
    await startMinimaNodeProcess().catch(() => undefined);
  } else {
    await restartMinimaNodeProcess();
  }
}

export async function restartMinimaContainer({ compact = false }: { compact?: boolean } = {}) {
  const release = reserveMinimaMutation();
  beginMinimaOperation("restart");
  let baseline;
  try {
    baseline = await getMinimaNodeRestartBaseline();
  } catch (error) {
    endMinimaOperation();
    release();
    throw error;
  }

  void performGracefulRestart(baseline, compact).catch((error) => {
    endMinimaOperation();
    console.error("Minima graceful restart failed:", error instanceof Error ? error.message : error);
  }).finally(release);

  return {
    ok: true as const,
    state: "restarting" as const,
    service: "minima",
    containerId: baseline.id.slice(0, 12)
  };
}
