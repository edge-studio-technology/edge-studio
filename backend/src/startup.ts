import { reconcileMinimaResync, stopMinimaResyncObserver } from "./features/minima/minima-resync.service.js";
import { env } from "./config/env.js";
import { db, runMigrations } from "./db/database.js";
import { createApp } from "./app.js";
import {
  startAutomationScheduler,
  stopAutomationScheduler,
} from "./features/automation/automation.service.js";
import {
  startIntegritasProofPoller,
  stopIntegritasProofPoller,
} from "./features/integritas/integritas-poll.service.js";
import {
  startMinimaHealthPoller,
  stopMinimaHealthPoller,
} from "./features/minima/minima-poll.service.js";
import {
  startMinimaAutoBackupScheduler,
  stopMinimaAutoBackupScheduler,
} from "./features/minima/minima-backup-scheduler.service.js";
import {
  startMqttIngestion,
  stopMqttIngestion,
} from "./features/data-sources/mqttIngestion.service.js";
import {
  startGpioIngestion,
  stopGpioIngestion,
} from "./features/data-sources/gpioIngestion.service.js";
import { stopGpioOutputHolders } from "./features/data-sources/gpioOutput.service.js";
import {
  startSessionCleanupScheduler,
  stopSessionCleanupScheduler,
} from "./features/auth/session.service.js";
import {
  startRetentionScheduler,
  stopRetentionScheduler,
} from "./features/retention/retention.service.js";
import { ensureDeviceId } from "./features/status/device.service.js";
import { connectDesktopNodeSupervisor } from "./features/minima/minima.node-process.js";
import { electronParentPort } from "./shared/electron-parent-port.js";
import {
  startMarketplaceSourceSync,
  stopMarketplaceSourceSync,
} from "./features/marketplace/marketplace.service.js";
import { startLoyaltyUptime, stopLoyaltyUptime } from "./features/loyalty/loyaltyUptime.service.js";

runMigrations();
await ensureDeviceId();
startAutomationScheduler();
startIntegritasProofPoller();
reconcileMinimaResync();
startMinimaHealthPoller();
startMinimaAutoBackupScheduler();
startMqttIngestion();
startGpioIngestion();
startSessionCleanupScheduler();
startRetentionScheduler();
startMarketplaceSourceSync();
startLoyaltyUptime();

const app = createApp();

app.listen(env.port, env.listenHost, () => {
  console.log(`edge-studio backend listening on port ${env.port}`);
  console.log(`File access root: ${env.hostFilesRoot}`);
  console.log(`Minima status URL: ${env.minimaStatusUrl}`);
  console.log(`Integritas connect base URL: ${env.integritasConnectBaseUrl}`);
  console.log(`Integritas base URL: ${env.integritasBaseUrl}`);
  console.log(`SQLite database path: ${env.databasePath}`);
});

function shutdown() {
  stopAutomationScheduler();
  stopIntegritasProofPoller();
  stopMinimaHealthPoller();
  stopMinimaResyncObserver();
  stopMinimaAutoBackupScheduler();
  stopMqttIngestion();
  stopGpioIngestion();
  stopGpioOutputHolders();
  stopSessionCleanupScheduler();
  stopRetentionScheduler();
  stopLoyaltyUptime();
  stopMarketplaceSourceSync();
  db.close();
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Windows delivers no SIGTERM to a child process, so the desktop app asks for a stop over Electron's parent port.
electronParentPort?.on("message", ({ data }) => {
  if (data === "shutdown") shutdown();
});
if (electronParentPort) connectDesktopNodeSupervisor(electronParentPort);
