import path from "node:path";

const repoRoot = process.env.EDGE_STUDIO_ROOT ?? process.cwd();

function resolveConfigPath(value: string) {
  return path.isAbsolute(value) ? value : path.resolve(repoRoot, value);
}

function resolveDatabasePath() {
  if (process.env.DATABASE_PATH) {
    return resolveConfigPath(process.env.DATABASE_PATH);
  }

  if (process.env.DATA_DIR) {
    return resolveConfigPath(path.join(process.env.DATA_DIR, "edge-studio.db"));
  }

  return "/data/edge-studio.db";
}

function resolveDataDir(databasePath: string) {
  if (process.env.DATA_DIR_IN_CONTAINER) {
    return process.env.DATA_DIR_IN_CONTAINER;
  }

  if (process.env.DATA_DIR) {
    return resolveConfigPath(process.env.DATA_DIR);
  }

  return path.dirname(databasePath);
}

function resolveHostFilesRoot() {
  const configured = process.env.HOST_FILES_ROOT ?? process.env.HOST_FILES_DIR;
  if (configured) {
    return resolveConfigPath(configured);
  }

  return "/host-files";
}

function resolveMinimaStatusUrl() {
  if (process.env.MINIMA_STATUS_URL) {
    return process.env.MINIMA_STATUS_URL;
  }

  const rpcPort = process.env.MINIMA_RPC_PORT ?? "9005";
  return `http://127.0.0.1:${rpcPort}/status`;
}

/**
 * Resource limits are operator-configurable but not operator-removable: a value outside
 * [min, max] is clamped rather than honoured, so raising a cap past what the Pi sustains
 * is not a supported configuration. See docs/adr/0017.
 */
function boundedNumber(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = Number(raw ?? fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

const MB = 1024 * 1024;

const databasePath = resolveDatabasePath();

export const env = {
  displaysEnabled: process.env.ENABLE_DISPLAYS === "true",
  displayHelperUrl: process.env.DISPLAY_HELPER_URL ?? "http://host.docker.internal:38183",
  displayHelperToken: process.env.DISPLAY_HELPER_TOKEN ?? "",
  // Which device catalogue and adapters apply: the Raspberry Pi stack or the desktop app (ADR 0050).
  platform: (process.env.EDGE_STUDIO_PLATFORM === "desktop" ? "desktop" : "pi") as "pi" | "desktop",
  port: Number(process.env.PORT ?? 3000),
  listenHost: process.env.LISTEN_HOST ?? "0.0.0.0",
  // Desktop builds serve the built frontend from the backend; on the Pi nginx serves it (ADR 0050).
  frontendDistDir: process.env.FRONTEND_DIST_DIR ? resolveConfigPath(process.env.FRONTEND_DIST_DIR) : "",
  buildVersion: process.env.EDGE_STUDIO_BUILD_VERSION ?? "unknown",
  buildCommit: process.env.EDGE_STUDIO_BUILD_COMMIT ?? "unknown",
  hostFilesRoot: resolveHostFilesRoot(),
  minimaStatusUrl: resolveMinimaStatusUrl(),
  // Set on desktop, where nothing outside the node limits who can reach its RPC port (ADR 0050).
  minimaRpcPassword: process.env.MINIMA_RPC_PASSWORD ?? "",
  // The folder Minima resolves `backups/` to: the shared mount on the Pi, the node's own data folder on desktop.
  minimaBackupsDir: process.env.MINIMA_BACKUPS_DIR ? resolveConfigPath(process.env.MINIMA_BACKUPS_DIR) : "/minima-backups",
  integritasConnectBaseUrl: process.env.INTEGRITAS_CONNECT_BASE_URL ?? "https://integritas.technology",
  integritasBaseUrl: process.env.INTEGRITAS_BASE_URL ?? "https://integritas.technology/core",
  integritasRequestId: process.env.INTEGRITAS_REQUEST_ID ?? "edge-studio",
  integritasRequestTimeoutMs: Number(process.env.INTEGRITAS_REQUEST_TIMEOUT_MS ?? 300000),
  integritasPollIntervalSeconds: Number(process.env.INTEGRITAS_POLL_INTERVAL_SECONDS ?? 30),
  integritasProofPollTimeoutMinutes: Number(process.env.INTEGRITAS_PROOF_POLL_TIMEOUT_MINUTES ?? 5),
  integritasDevicePollIntervalSeconds: Number(process.env.INTEGRITAS_DEVICE_POLL_INTERVAL_SECONDS ?? 5),
  integritasPortalUrl: process.env.INTEGRITAS_PORTAL_URL ?? "",
  // Data Marketplace (deployment configuration, ADR 0041). The installation key is server-side only.
  marketplaceUrl: process.env.MARKETPLACE_URL ?? "",
  marketplaceInstallationKey: process.env.MARKETPLACE_INSTALLATION_KEY ?? "",
  marketplaceDeliverySecret: process.env.MARKETPLACE_DELIVERY_SECRET ?? "",
  // Where the publisher sees DATA_DIR/marketplace-files: its read-only mount on the Pi, the folder itself on desktop.
  publisherListingFilesDir: process.env.PUBLISHER_LISTING_FILES_DIR ?? "/listing-files",
  databasePath,
  dataDir: resolveDataDir(databasePath),
  appSecret: process.env.APP_SECRET ?? "",
  dockerSocketPath: process.env.DOCKER_SOCKET_PATH ?? "/var/run/docker.sock",
  dockerSubnet: process.env.EDGE_STUDIO_DOCKER_SUBNET ?? "172.30.0.0/24",
  dockerGateway: process.env.EDGE_STUDIO_DOCKER_GATEWAY ?? "172.30.0.1",
  cookieSecure: process.env.COOKIE_SECURE === "true",
  cookieSameSite: "strict" as const,
  sessionCookieName: "session",
  // Legacy session policy bootstrap only; live limits are stored in SQLite (ADR 0041).
  sessionMaxAgeDays: Number(process.env.SESSION_MAX_AGE_DAYS ?? 7),
  sessionIdleHours: Number(process.env.SESSION_IDLE_HOURS ?? 24),
  // Legacy bootstrap inputs only; live monitoring reads SQLite (ADR 0041).
  minimaHealthPollIntervalSeconds: Number(process.env.MINIMA_HEALTH_POLL_INTERVAL_SECONDS ?? 60),
  minimaStallBlockAgeSeconds: Number(process.env.MINIMA_STALL_BLOCK_AGE_SECONDS ?? 300),
  minimaAutoResync: process.env.MINIMA_AUTO_RESYNC === "true",
  minimaAutoResyncCooldownMinutes: Number(process.env.MINIMA_AUTO_RESYNC_COOLDOWN_MINUTES ?? 30),
  mqttBrokerEnabled: process.env.ENABLE_MQTT_BROKER === "true",
  mqttPublicHost: process.env.MQTT_PUBLIC_HOST ?? "",
  mqttPublicPort: Number(process.env.MQTT_PUBLIC_PORT ?? 1883),
  mqttInternalUrl: process.env.MQTT_INTERNAL_URL ?? "mqtt://mqtt:1883",
  hostCapabilityDebug: process.env.HOST_CAPABILITY_DEBUG === "true",
  hostAgentUrl: process.env.HOST_AGENT_URL ?? "",
  hostAgentToken: process.env.HOST_AGENT_TOKEN ?? "",
  gpioEnabled: process.env.ENABLE_GPIO === "true",
  cameraEnabled: process.env.ENABLE_CAMERA === "true",
  cameraCaptureDir: process.env.CAMERA_CAPTURE_DIR ?? path.join(resolveDataDir(databasePath), "captures"),
  cameraMaxDurationSeconds: Number(process.env.CAMERA_MAX_DURATION_SECONDS ?? 30),
  cameraRetentionDays: Number(process.env.CAMERA_RETENTION_DAYS ?? 7),
  cameraPhotoCommand: process.env.CAMERA_PHOTO_COMMAND ?? "rpicam-still",
  cameraVideoCommand: process.env.CAMERA_VIDEO_COMMAND ?? "rpicam-vid",
  cameraHelperUrl: process.env.CAMERA_HELPER_URL ?? "http://host.docker.internal:38180",
  cameraHelperToken: process.env.CAMERA_HELPER_TOKEN ?? "",
  sensorsEnabled: process.env.ENABLE_SENSORS === "true",
  sensorHelperUrl: process.env.SENSOR_HELPER_URL ?? "http://host.docker.internal:38181",
  sensorHelperToken: process.env.SENSOR_HELPER_TOKEN ?? "",
  sensorReadTimeoutMs: Number(process.env.SENSOR_READ_TIMEOUT_MS ?? 5000),
  egressMaxResponseBytes: boundedNumber(process.env.EGRESS_MAX_RESPONSE_BYTES, 5 * MB, 64 * 1024, 50 * MB),
  egressTimeoutMs: boundedNumber(process.env.EGRESS_TIMEOUT_MS, 5000, 100, 60000),
  egressMaxTimeoutMs: 60000,
  egressMaxConcurrent: boundedNumber(process.env.EGRESS_MAX_CONCURRENT, 4, 1, 16),
  egressQueueLimit: boundedNumber(process.env.EGRESS_QUEUE_LIMIT, 32, 1, 256),
  // Stamping arbitrary files is the product, so the upload cap has a floor but no ceiling.
  uploadMaxFileBytes: boundedNumber(process.env.UPLOAD_MAX_FILE_BYTES, 100 * MB, MB, Number.MAX_SAFE_INTEGER),
  uploadMaxFiles: boundedNumber(process.env.UPLOAD_MAX_FILES, 1, 1, 8),
  uploadMaxFields: boundedNumber(process.env.UPLOAD_MAX_FIELDS, 8, 1, 64),
  mqttMaxPayloadBytes: boundedNumber(process.env.MQTT_MAX_PAYLOAD_BYTES, 256 * 1024, 1024, 4 * MB)
};
