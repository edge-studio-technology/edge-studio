import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { createMinimaSupervisor, type MinimaNodeReport } from "../src/minimaSupervisor.ts";

function setup() {
  const children: EventEmitter[] = [];
  const reports: MinimaNodeReport[] = [];
  const stopNode = mock.fn(async (node: ChildProcess) => {
    (node as unknown as EventEmitter).emit("exit", 0);
  });
  const supervisor = createMinimaSupervisor({
    startNode: () => {
      const child = new EventEmitter();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    stopNode,
    onReport: (report) => reports.push(report),
    restartDelayMs: 1_000,
  });
  return { children, reports, stopNode, supervisor, last: () => reports.at(-1)! };
}

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
afterEach(() => mock.timers.reset());

describe("Minima supervisor", () => {
  it("reports the node when it starts and on request", () => {
    const { supervisor, reports, last } = setup();
    supervisor.start();
    supervisor.handleCommand("report");

    assert.equal(reports.length, 2);
    assert.deepEqual(last(), { id: "minima-process", running: true, status: "running", startedAt: new Date(0).toISOString(), restartCount: 0 });
  });

  it("starts the node again after it exits, and counts the restart", () => {
    const { supervisor, children, last } = setup();
    supervisor.start();
    mock.timers.tick(120_000);
    children[0].emit("exit", 0);

    assert.equal(last().running, false);
    assert.equal(last().status, "exited");
    mock.timers.tick(1_000);
    assert.equal(children.length, 2);
    assert.equal(last().running, true);
    assert.equal(last().restartCount, 1);
    assert.equal(last().startedAt, new Date(121_000).toISOString());
  });

  it("waits longer each time the node exits soon after starting", () => {
    const { supervisor, children } = setup();
    supervisor.start();
    children[0].emit("exit", 1);
    mock.timers.tick(1_000);
    children[1].emit("exit", 1);
    mock.timers.tick(1_000);
    assert.equal(children.length, 2);
    mock.timers.tick(1_000);
    assert.equal(children.length, 3);
  });

  it("restarts by stopping the node and letting it come back", () => {
    const { supervisor, children, stopNode, last } = setup();
    supervisor.start();
    supervisor.handleCommand("restart");

    assert.equal(stopNode.mock.callCount(), 1);
    mock.timers.tick(1_000);
    assert.equal(children.length, 2);
    assert.equal(last().restartCount, 1);
  });

  it("starts a stopped node at once and ignores start while running", () => {
    const { supervisor, children } = setup();
    supervisor.start();
    supervisor.handleCommand("start");
    assert.equal(children.length, 1);

    children[0].emit("exit", 0);
    supervisor.handleCommand("start");
    assert.equal(children.length, 2);
    mock.timers.tick(60_000);
    assert.equal(children.length, 2);
  });

  it("does not start the node again once the app stops it", async () => {
    const { supervisor, children, stopNode } = setup();
    supervisor.start();
    await supervisor.stop();
    mock.timers.tick(60_000);
    supervisor.handleCommand("start");

    assert.equal(stopNode.mock.callCount(), 1);
    assert.equal(children.length, 1);
  });
});
