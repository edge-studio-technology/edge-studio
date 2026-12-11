import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { utilityProcess, type UtilityProcess } from "electron";

const STARTUP_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 10_000;

type BackendOptions = {
  stagedDir: string;
  dataDir: string;
  appSecret: string;
  minimaRpcPort: number;
  minimaRpcPassword: string;
  logFile: string;
};

export type RunningBackend = { process: UtilityProcess; url: string };

function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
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
  const port = await findFreeLoopbackPort();
  const backendRoot = path.join(options.stagedDir, "backend");
  fs.mkdirSync(options.dataDir, { recursive: true });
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
