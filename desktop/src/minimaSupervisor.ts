import type { ChildProcess } from "node:child_process";

/** What the backend's Minima page and resync observer read; the Pi gets the same facts from Docker. */
export type MinimaNodeReport = { id: string; running: boolean; status: "running" | "exited"; startedAt: string; restartCount: number };
export type MinimaNodeCommand = "report" | "start" | "restart";

type SupervisorOptions = {
  startNode: () => ChildProcess;
  stopNode: (node: ChildProcess) => Promise<void>;
  onReport: (report: MinimaNodeReport) => void;
  /** First restart delay; doubles while the node keeps exiting soon after starting. */
  restartDelayMs?: number;
};

const MAX_RESTART_DELAY_MS = 60_000;
const STABLE_RUN_MS = 60_000;

/**
 * Keeps the Minima node running the way Docker's `unless-stopped` policy does on the Pi: when the node exits for any
 * reason other than the app quitting, it is started again. Minima exits by design after a resync or `quit`.
 */
export function createMinimaSupervisor({ startNode, stopNode, onReport, restartDelayMs = 2_000 }: SupervisorOptions) {
  let node: ChildProcess | undefined;
  let running = false;
  let startedAt = new Date().toISOString();
  let restartCount = 0;
  let quickExits = 0;
  let restartTimer: NodeJS.Timeout | undefined;
  let stopped = false;

  const report = () => onReport({ id: "minima-process", running, status: running ? "running" : "exited", startedAt, restartCount });

  function launch() {
    restartTimer = undefined;
    const child = startNode();
    node = child;
    running = true;
    startedAt = new Date().toISOString();
    const launchedAt = Date.now();
    child.once("exit", () => {
      if (node !== child) return;
      running = false;
      report();
      if (stopped) return;
      quickExits = Date.now() - launchedAt < STABLE_RUN_MS ? quickExits + 1 : 0;
      const delay = Math.min(MAX_RESTART_DELAY_MS, restartDelayMs * 2 ** Math.max(0, quickExits - 1));
      restartTimer = setTimeout(() => {
        restartCount += 1;
        launch();
      }, delay);
    });
    report();
  }

  return {
    start: launch,
    handleCommand(command: MinimaNodeCommand) {
      if (command === "report") report();
      else if (command === "start" && !running && !stopped) {
        clearTimeout(restartTimer);
        restartCount += 1;
        launch();
      } else if (command === "restart" && running && node) void stopNode(node);
    },
    async stop() {
      stopped = true;
      clearTimeout(restartTimer);
      if (node && running) await stopNode(node);
    },
  };
}
