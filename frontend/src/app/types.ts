import type { LucideIcon } from "lucide-react";

export type Tone = "neutral" | "good" | "warn" | "error";
export type Status = "neutral" | "success" | "warning" | "error";
export type NavId =
  | "dashboard"
  | "node"
  | "wallet"
  | "integritas"
  | "data"
  | "workflows"
  | "diagnostics"
  | "marketplace"
  | "settings";
export type NavItem = { id: NavId; label: string; icon: LucideIcon; badge?: string };

type UpdateServiceStatus = {
  service: string;
  currentImage: string | null;
  targetImage: string;
  upToDate: boolean;
};
export type UpdateStatusSummary = {
  checkedAt: string;
  services: UpdateServiceStatus[];
  currentVersion: string | null;
  availableVersion: string;
} | null;

type UpdateManifest = {
  frontend: string;
  backend: string;
  updateAgent: string;
  version: string;
  createdAt: string;
};
export type UpdateStatus = {
  manifest: UpdateManifest;
  services: UpdateServiceStatus[];
  currentVersion: string | null;
  changelog: { markdown: string; fetchedAt: string } | null;
};

export type MinimaNodeState = "running" | "starting" | "stopped" | "error" | "restarting";
export type MinimaSyncStatus = "active" | "stale" | "syncing" | "unavailable";
export type MinimaResyncPhase = "starting" | "in_progress" | "recovering" | "completed" | "failed" | "unconfirmed";
export type MinimaResyncOperation = {
  id: string;
  phase: MinimaResyncPhase;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  outcome: "completed" | "failed" | "unconfirmed" | null;
  recovered: boolean;
  busy: boolean;
  message: string;
  events: { at: string; phase: MinimaResyncPhase; message: string; errorDetails?: unknown }[];
  errorDetails: unknown | null;
};
export type MinimaResyncSummary = Pick<MinimaResyncOperation, "id" | "phase" | "startedAt" | "updatedAt" | "finishedAt" | "outcome" | "recovered" | "busy">;
export type MinimaNodeStatus = {
  resync?: MinimaResyncSummary | null;
  metricsObservedAt?: string;
  checkedAt: string;
  state: MinimaNodeState;
  container: {
    state: string;
    status: string;
    cpuPercent: number | null;
    metricsPending?: boolean;
    metricsObservedAt?: string | null;
    memory: { usage: string | null; limit: string | null } | null;
  } | null;
  /** Desktop app only; the Pi reports the node through `container`. */
  nodeProcess?: { running: boolean; startedAt: string; restartCount: number } | null;
  rpc: {
    ok: boolean;
    error?: string;
    raw?: unknown;
  };
  sync: {
    synced: boolean | null;
    status: MinimaSyncStatus;
    block: number | null;
    blockTime: string | null;
    blockAgeSeconds: number | null;
  };
  health: {
    peerCount: number | null;
    peersKnown: number | null;
  };
  node: {
    memoryRam: string | null;
    memoryDisk: string | null;
  };
  storage: {
    dataPath: string;
    containerDisk: string | null;
    chainDataDisk: string | null;
  };
  config: {
    megammrHost: string;
    megammrHostSource: "database" | "default";
  };
  monitoring: {
    stallDetected: boolean;
    stallThresholdSeconds: number;
    autoResyncEnabled: boolean;
    lastPollerCheckAt: string | null;
    lastStallDetectedAt: string | null;
    lastAutoResyncAt: string | null;
    lastAutoResyncResult: string | null;
  };
};
export type MinimaConfig = { megammrHost: string; megammrHostSource: "database" | "default" };

export type MinimaRuntimeSettings = {
  healthPollIntervalSeconds: number;
  stallBlockAgeSeconds: number;
  autoResyncEnabled: boolean;
  autoResyncCooldownMinutes: number;
};

export type MinimaRuntimeSettingsResponse = {
  settings: MinimaRuntimeSettings;
  limits: Record<Exclude<keyof MinimaRuntimeSettings, "autoResyncEnabled">, { min: number; max: number }>;
};
export type MinimaCommandResult = {
  ok: boolean;
  status?: number;
  command?: string;
  body?: unknown;
  error?: string;
};
export type MinimaPeersResponse = {
  ok: boolean;
  count: number | null;
  peers: string[];
  command?: string;
  error?: string;
};
export type MinimaRestartResult = {
  ok: true;
  state: "restarting";
  service: string;
  containerId: string;
};
export type MinimaAutoRestartResponse = { autoRestartEnabled: boolean };
export type MinimaConsoleCatalogEntry = {
  key: string;
  verb: string;
  label: string;
  kind: "read" | "write";
  defaultEnabled: boolean;
};
export type MinimaConsoleWhitelist = {
  catalog: MinimaConsoleCatalogEntry[];
  enabledKeys: string[];
};
export type MinimaBackupEntry = { fileName: string; sizeBytes: number; createdAt: string };
export type MinimaBackupListResponse = MinimaBackupEntry[];
// Backup/restore responses are purpose-built DTOs, not the raw RPC envelope — the command
// string carries the backup password, so it never reaches the client.
export type MinimaBackupCreateResult = {
  ok: boolean;
  status: number;
  fileName: string;
  auto: boolean;
  sizeBytes: number | null;
  createdAt: string | null;
};
export type MinimaBackupRestoreResult = { ok: boolean; status: number; fileName: string };
export type MinimaConsoleRunResult = MinimaResyncOperation | MinimaCommandResult | MinimaBackupCreateResult | MinimaBackupRestoreResult;
export type MinimaAutoBackupResponse = { autoBackupEnabled: boolean };
export type MinimaBackupPasswordResponse = { hasPassword: boolean };
export type IntegritasConfig = {
  baseUrl: string;
  requestId: string;
  hasApiKey: boolean;
  apiKeySource: "connect" | "database" | "environment" | "none";
  portalUrl: string;
};
export type StatusOverview = {
  generatedAt: string;
  services: Array<{
    name: string;
    ok: boolean;
    status: string;
    details?: unknown;
    error?: string;
    checkedAt?: string;
  }>;
  resources?: {
    containers?: Array<{
      service: string;
      containerId: string;
      state: string;
      status: string;
      cpuPercent: number | null;
      memory: { usage?: string | null; limit?: string | null } | null;
      disk: { rootFs?: string | null };
    }>;
    disks?: Array<{ path: string; used: string; total: string; free: string; usedPercent: number }>;
    error?: string;
  };
};
