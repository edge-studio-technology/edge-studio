import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

const docker = vi.hoisted(() => ({
  getComposeServiceContainer: vi.fn(),
  inspectContainer: vi.fn(),
  startComposeService: vi.fn(),
  restartComposeService: vi.fn(),
  getContainerRestartBaseline: vi.fn(),
  waitForContainerRestart: vi.fn()
}));
vi.mock("../../../src/features/status/docker.service.js", () => ({
  getComposeServiceContainer: docker.getComposeServiceContainer,
  inspectContainer: docker.inspectContainer
}));
vi.mock("../../../src/features/status/docker.control.js", () => ({
  startComposeService: docker.startComposeService,
  restartComposeService: docker.restartComposeService,
  getContainerRestartBaseline: docker.getContainerRestartBaseline,
  waitForContainerRestart: docker.waitForContainerRestart
}));

const { env } = await import("../../../src/config/env.js");
const nodeProcess = await import("../../../src/features/minima/minima.node-process.js");

function fakeSupervisor() {
  const listeners: ((message: { data: unknown }) => void)[] = [];
  const posted: unknown[] = [];
  return {
    posted,
    port: { on: (_event: "message", listener: (message: { data: unknown }) => void) => listeners.push(listener), postMessage: (message: unknown) => posted.push(message) },
    report: (node: { running: boolean; status: string; startedAt: string; restartCount: number }) =>
      listeners.forEach((listener) => listener({ data: { type: "minima-node", node: { id: "minima-process", ...node } } }))
  };
}

afterEach(() => {
  env.platform = "pi";
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("on the Pi", () => {
  it("inspects the Minima container", async () => {
    docker.getComposeServiceContainer.mockResolvedValue({ Id: "abc123" });
    docker.inspectContainer.mockResolvedValue({ Id: "abc123", RestartCount: 2, State: { Running: true, Status: "running", StartedAt: "2026-12-14T10:00:00Z" } });

    assert.deepEqual(await nodeProcess.inspectMinimaNodeProcess(), { id: "abc123", running: true, status: "running", startedAt: "2026-12-14T10:00:00Z", restartCount: 2 });
  });

  it("reports no process when there is no container", async () => {
    docker.getComposeServiceContainer.mockResolvedValue(null);
    assert.equal(await nodeProcess.inspectMinimaNodeProcess(), null);
    await assert.rejects(nodeProcess.getMinimaNodeRestartBaseline(), /Docker container not found for service "minima"/);
  });

  it("starts, restarts and waits through Docker", async () => {
    docker.getComposeServiceContainer.mockResolvedValue({ Id: "abc123" });
    docker.getContainerRestartBaseline.mockResolvedValue({ restartCount: 1, startedAt: "t1" });
    docker.waitForContainerRestart.mockResolvedValue(true);

    const baseline = await nodeProcess.getMinimaNodeRestartBaseline();
    assert.deepEqual(baseline, { id: "abc123", restartCount: 1, startedAt: "t1" });
    assert.equal(await nodeProcess.waitForMinimaNodeRestart(baseline, 1000, 10), true);
    assert.deepEqual(docker.waitForContainerRestart.mock.calls[0], ["abc123", { restartCount: 1, startedAt: "t1" }, 1000, 10]);
    await nodeProcess.startMinimaNodeProcess();
    await nodeProcess.restartMinimaNodeProcess();
    assert.deepEqual(docker.startComposeService.mock.calls[0], ["minima"]);
    assert.deepEqual(docker.restartComposeService.mock.calls[0], ["minima"]);
  });
});

describe("in the desktop app", () => {
  let supervisor: ReturnType<typeof fakeSupervisor>;

  beforeEach(() => {
    env.platform = "desktop";
    supervisor = fakeSupervisor();
    nodeProcess.connectDesktopNodeSupervisor(supervisor.port);
  });

  it("reports the node the desktop app last described, without Docker", async () => {
    supervisor.report({ running: false, status: "exited", startedAt: "t1", restartCount: 0 });

    assert.deepEqual(await nodeProcess.inspectMinimaNodeProcess(), { id: "minima-process", running: false, status: "exited", startedAt: "t1", restartCount: 0 });
    assert.equal(docker.getComposeServiceContainer.mock.calls.length, 0);
  });

  it("asks for a report on connect, then to start or restart the node", async () => {
    await nodeProcess.startMinimaNodeProcess();
    await nodeProcess.restartMinimaNodeProcess();

    assert.deepEqual(supervisor.posted, [
      { type: "minima-node-command", command: "report" },
      { type: "minima-node-command", command: "start" },
      { type: "minima-node-command", command: "restart" }
    ]);
  });

  it("waits until the desktop app reports a new node process", async () => {
    vi.useFakeTimers();
    supervisor.report({ running: true, status: "running", startedAt: "t1", restartCount: 0 });
    const baseline = await nodeProcess.getMinimaNodeRestartBaseline();

    const cycled = nodeProcess.waitForMinimaNodeRestart(baseline, 10_000, 100);
    await vi.advanceTimersByTimeAsync(300);
    supervisor.report({ running: true, status: "running", startedAt: "t2", restartCount: 1 });
    await vi.advanceTimersByTimeAsync(200);

    assert.equal(await cycled, true);
  });

  it("gives up waiting when no new process is reported in time", async () => {
    vi.useFakeTimers();
    supervisor.report({ running: true, status: "running", startedAt: "t1", restartCount: 0 });
    const cycled = nodeProcess.waitForMinimaNodeRestart(await nodeProcess.getMinimaNodeRestartBaseline(), 1000, 100);
    await vi.advanceTimersByTimeAsync(1100);

    assert.equal(await cycled, false);
  });
});
