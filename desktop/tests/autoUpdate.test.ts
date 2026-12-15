import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { startAutoUpdates, type Updater } from "../src/autoUpdate.ts";

const SIX_HOURS = 6 * 60 * 60 * 1000;

function setup(answer = true) {
  const events = new EventEmitter();
  const updater = Object.assign(events, {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    checkForUpdates: mock.fn(async () => null),
    quitAndInstall: mock.fn(() => undefined),
  }) as unknown as Updater & EventEmitter & { checkForUpdates: ReturnType<typeof mock.fn>; quitAndInstall: ReturnType<typeof mock.fn> };
  const askToRestart = mock.fn(async (_version: string) => answer);
  const log = mock.fn((_message: string) => undefined);
  const stop = startAutoUpdates({ updater, askToRestart, log });
  return { updater, askToRestart, log, stop };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => mock.timers.enable({ apis: ["setInterval"] }));
afterEach(() => mock.timers.reset());

describe("auto-update", () => {
  it("downloads in the background, installs only on request, and checks at start and every six hours", () => {
    const { updater, stop } = setup();
    assert.equal(updater.autoDownload, true);
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.equal(updater.checkForUpdates.mock.callCount(), 1);
    mock.timers.tick(SIX_HOURS);
    assert.equal(updater.checkForUpdates.mock.callCount(), 2);
    stop();
    mock.timers.tick(SIX_HOURS);
    assert.equal(updater.checkForUpdates.mock.callCount(), 2);
  });

  it("asks to restart once an update is downloaded, and installs when the user agrees", async () => {
    const { updater, askToRestart } = setup(true);
    updater.emit("update-downloaded", { version: "0.48.0" });
    await flush();
    assert.deepEqual(askToRestart.mock.calls[0].arguments, ["0.48.0"]);
    assert.equal(updater.quitAndInstall.mock.callCount(), 1);
  });

  it("does not install when the user chooses later, and asks only once per version", async () => {
    const { updater, askToRestart } = setup(false);
    updater.emit("update-downloaded", { version: "0.48.0" });
    await flush();
    updater.emit("update-downloaded", { version: "0.48.0" });
    await flush();
    assert.equal(askToRestart.mock.callCount(), 1);
    assert.equal(updater.quitAndInstall.mock.callCount(), 0);
  });

  it("logs a failure once, from the updater's error event, and never throws", async () => {
    const { updater, log } = setup();
    updater.checkForUpdates.mock.mockImplementation(async () => {
      throw new Error("offline");
    });
    mock.timers.tick(SIX_HOURS);
    await flush();
    updater.emit("error", new Error("offline"));
    assert.deepEqual(log.mock.calls.map((call) => call.arguments[0]), ["Update failed: offline"]);
  });
});
