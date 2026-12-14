import { env } from "../../config/env.js";
import type { ElectronParentPort } from "../../shared/electron-parent-port.js";
import { getContainerRestartBaseline, restartComposeService, startComposeService, waitForContainerRestart } from "../status/docker.control.js";
import { getComposeServiceContainer, inspectContainer } from "../status/docker.service.js";

/** The running Minima node: its Docker container on the Pi, the Java process the desktop app supervises on desktop. */
export type MinimaNodeProcess = { id: string; running: boolean; status: string; startedAt: string; restartCount: number };
export type MinimaNodeRestartBaseline = { id: string; restartCount: number; startedAt: string };

let desktopSupervisor: ElectronParentPort | undefined;
let desktopNode: MinimaNodeProcess | null = null;

function isNodeReport(data: unknown): data is { type: "minima-node"; node: MinimaNodeProcess } {
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === "minima-node";
}

/** The desktop app reports each node start and exit, and restarts the node when it exits, as Docker's restart policy does. */
export function connectDesktopNodeSupervisor(port: ElectronParentPort) {
  desktopSupervisor = port;
  port.on("message", ({ data }) => {
    if (isNodeReport(data)) desktopNode = data.node;
  });
  // The desktop app may have reported the node before this listener existed.
  sendDesktopCommand("report");
}

function sendDesktopCommand(command: "report" | "start" | "restart") {
  if (!desktopSupervisor) throw new Error("The desktop app is not managing the Minima node");
  desktopSupervisor.postMessage({ type: "minima-node-command", command });
}

export async function inspectMinimaNodeProcess(): Promise<MinimaNodeProcess | null> {
  if (env.platform === "desktop") return desktopNode;
  const container = await getComposeServiceContainer("minima");
  if (!container) return null;
  const info = await inspectContainer(container.Id);
  return { id: container.Id, running: info.State.Running, status: info.State.Status, startedAt: info.State.StartedAt, restartCount: info.RestartCount };
}

export async function getMinimaNodeRestartBaseline(): Promise<MinimaNodeRestartBaseline> {
  if (env.platform === "desktop") {
    if (!desktopNode) throw new Error("The desktop app has not reported the Minima node yet");
    return { id: desktopNode.id, restartCount: desktopNode.restartCount, startedAt: desktopNode.startedAt };
  }
  const container = await getComposeServiceContainer("minima");
  if (!container) throw new Error('Docker container not found for service "minima"');
  return { id: container.Id, ...(await getContainerRestartBaseline(container.Id)) };
}

// Polls until the restart count or start time differs from the baseline. See docs/adr/0001-minima-graceful-node-restart.md.
export async function waitForMinimaNodeRestart(baseline: MinimaNodeRestartBaseline, timeoutMs: number, pollMs: number): Promise<boolean> {
  if (env.platform !== "desktop") {
    return waitForContainerRestart(baseline.id, { restartCount: baseline.restartCount, startedAt: baseline.startedAt }, timeoutMs, pollMs);
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (desktopNode && (desktopNode.restartCount !== baseline.restartCount || desktopNode.startedAt !== baseline.startedAt)) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return false;
}

/** Starts a stopped node; does nothing if it is running. */
export async function startMinimaNodeProcess() {
  if (env.platform === "desktop") sendDesktopCommand("start");
  else await startComposeService("minima");
}

/** Restarts the node without asking it to shut down first; the fallback when a graceful quit did not cycle it. */
export async function restartMinimaNodeProcess() {
  if (env.platform === "desktop") sendDesktopCommand("restart");
  else await restartComposeService("minima");
}
