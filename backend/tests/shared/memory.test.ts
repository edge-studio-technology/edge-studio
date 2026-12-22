import assert from "node:assert/strict";
import { beforeEach, describe, it, vi } from "vitest";

const { os, si } = vi.hoisted(() => ({
  os: { platform: vi.fn(), freemem: vi.fn() },
  si: { mem: vi.fn() }
}));

vi.mock("node:os", () => ({ default: os }));
vi.mock("systeminformation", () => ({ default: si }));

const { readAvailableMemoryBytes } = await import("../../src/shared/memory.js");

beforeEach(() => {
  os.platform.mockReset();
  os.freemem.mockReset().mockReturnValue(100);
  si.mem.mockReset();
});

describe("readAvailableMemoryBytes", () => {
  it("uses os.freemem() off macOS without asking systeminformation", async () => {
    os.platform.mockReturnValue("linux");

    assert.equal(await readAvailableMemoryBytes(), 100);
    assert.equal(si.mem.mock.calls.length, 0);
  });

  it("counts memory macOS can reclaim as available", async () => {
    os.platform.mockReturnValue("darwin");
    si.mem.mockResolvedValue({ available: 5_600_000_000, free: 160_000_000 });

    assert.equal(await readAvailableMemoryBytes(), 5_600_000_000);
  });

  it("falls back to os.freemem() on macOS when systeminformation fails or reports nothing", async () => {
    os.platform.mockReturnValue("darwin");
    si.mem.mockRejectedValueOnce(new Error("vm_stat failed"));
    assert.equal(await readAvailableMemoryBytes(), 100);

    si.mem.mockResolvedValueOnce({ available: 0 });
    assert.equal(await readAvailableMemoryBytes(), 100);
  });
});
