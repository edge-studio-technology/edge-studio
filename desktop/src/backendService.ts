import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { app, utilityProcess, type UtilityProcess } from "electron";

const STARTUP_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 10_000;

type BackendOptions = {
  stagedDir: string;
  dataDir: string;
  appSecret: string;
  minimaRpcPort: number;
  minimaRpcPassword: string;
  minimaBackupsDir: string;
  marketplaceDeliverySecret: string;
  logFile: string;
};

export type RunningBackend = { process: UtilityProcess; url: string };

/** Resolves the port the OS bound on 127.0.0.1 (0 asks for any free one), or null when the port is taken. */
export function tryLoopbackPort(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => {
      const bound = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(bound));
    });
  });
}

// The UI keeps preferences such as the guided tour's "seen" flag in localStorage, which is scoped to the page's
// origin, so the backend reuses the port of the previous launch whenever it is still free.
async function chooseBackendPort(portFile: string): Promise<number> {
  const savedPort = fs.existsSync(portFile) ? Number(fs.readFileSync(portFile, "utf8")) : NaN;
  if (Number.isInteger(savedPort) && savedPort > 0 && savedPort < 65536 && (await tryLoopbackPort(savedPort))) {
    return savedPort;
  }

  const port = await tryLoopbackPort(0);
  if (port === null) throw new Error("No free port on 127.0.0.1 for the backend.");
  fs.writeFileSync(portFile, String(port));
  return port;
}

async function waitForHealthy(url: string, backend: UtilityProcess): Promise<void> {
  let exitCode: number | null = null;
  backend.once("exit", (code) => (exitCode = code));
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (exitCode !== null) throw new Error(`The backend exited during start-up (code ${exitCode}).`);
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The backend did not become healthy within 30 seconds.");
}

/** Runs the shared Edge Studio backend in an Electron utility process, reachable only from this machine. */
export async function startBackend(options: BackendOptions): Promise<RunningBackend> {
  fs.mkdirSync(options.dataDir, { recursive: true });
  const port = await chooseBackendPort(path.join(options.dataDir, "backend-port"));
  const backendRoot = path.join(options.stagedDir, "backend");
  fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
  const log = fs.createWriteStream(options.logFile, { flags: "a" });

  const backend = utilityProcess.fork(path.join(backendRoot, "dist", "index.js"), [], {
    serviceName: "Edge Studio backend",
    cwd: backendRoot,
    stdio: "pipe",
    env: {
      ...process.env,
      NODE_ENV: "production",
      EDGE_STUDIO_ROOT: backendRoot,
      PORT: String(port),
      LISTEN_HOST: "127.0.0.1",
      DATA_DIR: options.dataDir,
      HOST_FILES_DIR: path.join(options.dataDir, "host-files"),
      FRONTEND_DIST_DIR: path.join(options.stagedDir, "frontend"),
      APP_SECRET: options.appSecret,
      MINIMA_RPC_PORT: String(options.minimaRpcPort),
      MINIMA_RPC_PASSWORD: options.minimaRpcPassword,
      MINIMA_BACKUPS_DIR: options.minimaBackupsDir,
      EDGE_STUDIO_PLATFORM: "desktop",
      // A packaged app carries the root release version (electron-builder.config.mjs); a dev run stays "unknown".
      ...(app.isPackaged ? { EDGE_STUDIO_BUILD_VERSION: app.getVersion() } : {}),
      MARKETPLACE_DELIVERY_SECRET: options.marketplaceDeliverySecret,
      // The publisher runs on this machine, so it reads listing files from the backend's own folder.
      PUBLISHER_LISTING_FILES_DIR: path.join(options.dataDir, "marketplace-files"),
      COOKIE_SECURE: "true",
    },
  });
  backend.stdout?.pipe(log);
  backend.stderr?.pipe(log);

  const url = `http://127.0.0.1:${port}`;
  await waitForHealthy(url, backend);
  return { process: backend, url };
}

/** Asks the backend to stop its schedulers and close SQLite, and kills it only if it does not exit in time. */
export async function stopBackend(backend: UtilityProcess): Promise<void> {
  if (backend.pid === undefined) return;
  const exited = new Promise<void>((resolve) => backend.once("exit", () => resolve()));
  backend.postMessage("shutdown");

  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), STOP_GRACE_MS)),
  ]);
  if (timedOut) {
    backend.kill();
    await exited;
  }
}
