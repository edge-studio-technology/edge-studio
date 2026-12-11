import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const si = vi.hoisted(() => ({
  currentLoad: vi.fn(),
  cpuTemperature: vi.fn(),
  graphics: vi.fn(),
  fsSize: vi.fn(),
  battery: vi.fn(),
  networkInterfaces: vi.fn(),
  networkStats: vi.fn()
}));
vi.mock("systeminformation", () => ({ default: si }));

const { readSystemHardware } = await import("../../../src/features/data-sources/systemHardware.service.js");

function mockDesktopReadings() {
  si.currentLoad.mockResolvedValue({ currentLoad: 6.4274 });
  si.cpuTemperature.mockResolvedValue({ main: null });
  si.graphics.mockResolvedValue({ controllers: [{ vendor: "NVIDIA", model: "GeForce RTX 2070 SUPER", vram: 8192, utilizationGpu: 6, temperatureGpu: 54, serial: "SERIAL" }] });
  si.fsSize.mockResolvedValue([{ fs: "C:", mount: "C:", type: "NTFS", size: 2000, used: 1000, available: 1000, use: 50 }]);
  si.battery.mockResolvedValue({ hasBattery: false, serial: "BAT-SERIAL" });
  si.networkInterfaces.mockResolvedValue([
    { iface: "Ethernet", type: "wired", operstate: "up", speed: 100, internal: false, default: true, mac: "aa:bb:cc:dd:ee:ff" },
    { iface: "Loopback", type: "", operstate: "down", speed: null, internal: true, default: false, mac: "" }
  ]);
  si.networkStats.mockResolvedValue([{ iface: "Ethernet", rx_bytes: 7000, tx_bytes: 2000 }]);
}

describe("readSystemHardware", () => {
  beforeEach(() => mockDesktopReadings());
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  it("reports CPU load, GPUs, disks, battery and network links without hardware identifiers", async () => {
    const hardware = await readSystemHardware();

    assert.equal(hardware.cpuLoadPercent, 6.4);
    assert.equal(hardware.cpuTemperatureC, null);
    assert.deepEqual(hardware.gpus, [{ vendor: "NVIDIA", model: "GeForce RTX 2070 SUPER", memoryMb: 8192, utilizationPercent: 6, temperatureC: 54 }]);
    assert.deepEqual(hardware.disks, [{ mount: "C:", type: "NTFS", sizeBytes: 2000, usedBytes: 1000, availableBytes: 1000, usePercent: 50 }]);
    assert.deepEqual(hardware.battery, { present: false });
    assert.deepEqual(hardware.links, [{ name: "Ethernet", type: "wired", state: "up", speedMbps: 100, isDefault: true, rxBytes: 7000, txBytes: 2000 }]);
    assert.doesNotMatch(JSON.stringify(hardware), /SERIAL|aa:bb/);
  });

  it("samples CPU load before starting the other queries", async () => {
    await readSystemHardware();

    expect(si.currentLoad.mock.invocationCallOrder[0]).toBeLessThan(si.graphics.mock.invocationCallOrder[0]);
    expect(si.currentLoad.mock.invocationCallOrder[0]).toBeLessThan(si.fsSize.mock.invocationCallOrder[0]);
  });

  it("reports charge and charging state when there is a battery", async () => {
    si.battery.mockResolvedValue({ hasBattery: true, percent: 81, isCharging: true, acConnected: true, timeRemaining: -1 });

    assert.deepEqual((await readSystemHardware()).battery, { present: true, percent: 81, charging: true, acConnected: true, timeRemainingMinutes: null });
  });

  it("leaves a reading null when its query fails or does not answer in time", async () => {
    vi.useFakeTimers();
    si.graphics.mockRejectedValue(new Error("lspci: not found"));
    si.fsSize.mockReturnValue(new Promise(() => {}));

    const pending = readSystemHardware();
    await vi.advanceTimersByTimeAsync(5000);
    const hardware = await pending;

    assert.equal(hardware.gpus, null);
    assert.equal(hardware.disks, null);
    assert.equal(hardware.cpuLoadPercent, 6.4);
  });
});
