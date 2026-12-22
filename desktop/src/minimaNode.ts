import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const MINIMA_RPC_PORT = 9005;
const QUIT_GRACE_MS = 60_000;

type MinimaNodeOptions = {
  javaHome: string;
  jarFile: string;
  dataDir: string;
  logFile: string;
  rpcPassword: string;
};

function rpcAuthorization(rpcPassword: string) {
  return `Basic ${Buffer.from(`minima:${rpcPassword}`).toString("base64")}`;
}

/**
 * Starts the bundled Minima Core node with the same settings the Pi's Compose service passes. Its RPC port listens
 * on every interface, so an RPC password is always set.
 */
export function startMinimaNode({ javaHome, jarFile, dataDir, logFile, rpcPassword }: MinimaNodeOptions): ChildProcess {
  const javaBinary = path.join(javaHome, "bin", process.platform === "win32" ? "java.exe" : "java");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.createWriteStream(logFile, { flags: "a" });

  const node = spawn(
    javaBinary,
    // With rpccrlf, Minima ends RPC header lines with "\r" plus println's separator; on Windows that gives "\r\r\n",
    // which Node 24's HTTP parser rejects. A "\n" separator gives the "\r\n" the node produces on Linux.
    ["-Dline.separator=\n", "-jar", jarFile, "-data", path.join(dataDir, ".minima"), "-basefolder", dataDir],
    {
      cwd: dataDir,
      windowsHide: true,
      // No stdin, as in the Pi's container: Minima's console reader would otherwise keep the JVM alive after the node
      // stops itself (quit, a resync), so the process never exits and is never restarted.
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        // Without it, Minima's console reader spins on the empty stdin and keeps a CPU core busy (ADR 0054).
        minima_daemon: "true",
        minima_rpcenable: "true",
        minima_rpccrlf: "true",
        minima_rpcpassword: rpcPassword,
        minima_p2pnodes: "https://spartacusrex.com/minimapeers.txt",
        minima_rescuenode: "megammr.minima.global:9001",
      },
    },
  );
  node.stdout?.pipe(log);
  node.stderr?.pipe(log);
  return node;
}

/** Asks the node to quit over RPC so it closes its databases, and kills it only if it does not exit in time. */
export async function stopMinimaNode(node: ChildProcess, rpcPassword: string): Promise<void> {
  if (node.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => node.once("exit", () => resolve()));

  try {
    await fetch(`http://127.0.0.1:${MINIMA_RPC_PORT}/quit`, {
      headers: { Authorization: rpcAuthorization(rpcPassword) },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // The node may close the connection while quitting; the exit wait below decides.
  }

  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), QUIT_GRACE_MS)),
  ]);
  if (timedOut) {
    node.kill();
    await exited;
  }
}
