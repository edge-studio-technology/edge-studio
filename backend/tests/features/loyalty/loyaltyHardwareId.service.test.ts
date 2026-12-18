import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const MAC = "dc:a6:32:01:02:03";

let teardown: () => void;
let db: import("better-sqlite3").Database;
let env: typeof import("../../../src/config/env.js").env;
let service: typeof import("../../../src/features/loyalty/loyaltyHardwareId.service.js");

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

beforeAll(async () => {
  ({ db, teardown } = await setupTestDatabase());
  env = (await import("../../../src/config/env.js")).env;
  service = await import("../../../src/features/loyalty/loyaltyHardwareId.service.js");
});

afterAll(() => teardown());

beforeEach(() => {
  service.setHardwareIdConsent(false, null); // also clears the cached value
  db.exec("DELETE FROM audit_events");
  env.platform = "pi";
  env.hostAgentUrl = "http://host-agent:38182";
  env.hostAgentToken = "agent-token";
  env.hostCapabilityDebug = false;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(reply(200, { hardwareId: MAC }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("consent", () => {
  it("is off by default and supported on a Pi with a host agent", () => {
    assert.deepEqual(service.getHardwareIdConsent(), { enabled: false, supported: true });
  });

  it("is unsupported on desktop or without a host agent", () => {
    env.platform = "desktop";
    assert.equal(service.getHardwareIdConsent().supported, false);
    env.platform = "pi";
    env.hostAgentToken = "";
    assert.equal(service.getHardwareIdConsent().supported, false);
  });

  it("stores only the flag and audits each change", () => {
    service.setHardwareIdConsent(true, "admin-1");

    assert.equal(service.getHardwareIdConsent().enabled, true);
    const settings = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'loyalty.%'").all();
    assert.deepEqual(settings, [{ key: "loyalty.hardwareIdConsent", value: "true" }]);
    const audits = db.prepare("SELECT action, user_id AS userId FROM audit_events").all();
    assert.deepEqual(audits, [{ action: "loyalty.hardware_id_consent.enabled", userId: "admin-1" }]);
  });
});

describe("readLoyaltyHardwareId", () => {
  it("sends nothing and never asks the host agent without consent", async () => {
    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("reads the address from the fixed host-agent path with the backend token", async () => {
    service.setHardwareIdConsent(true, "admin-1");

    assert.equal(await service.readLoyaltyHardwareId(), MAC);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    assert.equal(url, "http://host-agent:38182/identity/hardware");
    assert.equal((init.headers as Record<string, string>).Authorization, "Bearer agent-token");
  });

  it("asks the host agent once and keeps the answer", async () => {
    service.setHardwareIdConsent(true, "admin-1");

    await service.readLoyaltyHardwareId();
    assert.equal(await service.readLoyaltyHardwareId(), MAC);
    assert.equal(fetchMock.mock.calls.length, 1);
  });

  it("keeps a none answer and sends nothing", async () => {
    service.setHardwareIdConsent(true, "admin-1");
    fetchMock.mockResolvedValue(reply(200, { hardwareId: "none" }));

    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    assert.equal(fetchMock.mock.calls.length, 1);
  });

  it("sends nothing and retries next time when an older host agent has no such path", async () => {
    service.setHardwareIdConsent(true, "admin-1");
    fetchMock.mockResolvedValueOnce(reply(404, { error: "Not found" }));

    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    assert.equal(await service.readLoyaltyHardwareId(), MAC);
    assert.equal(fetchMock.mock.calls.length, 2);
  });

  it("sends nothing when the host agent is unreachable", async () => {
    service.setHardwareIdConsent(true, "admin-1");
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    assert.equal(await service.readLoyaltyHardwareId(), undefined);
  });

  it("sends nothing for an answer that is not one normalised address", async () => {
    service.setHardwareIdConsent(true, "admin-1");
    for (const hardwareId of ["DC:A6:32:01:02:03", "dc:a6:32:01:02", 12, null]) {
      fetchMock.mockResolvedValueOnce(reply(200, { hardwareId }));
      assert.equal(await service.readLoyaltyHardwareId(), undefined, String(hardwareId));
    }
  });

  it("sends nothing on desktop or without a host agent", async () => {
    service.setHardwareIdConsent(true, "admin-1");
    env.platform = "desktop";
    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    env.platform = "pi";
    env.hostAgentUrl = "";
    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("forgets the cached address when consent is withdrawn", async () => {
    service.setHardwareIdConsent(true, "admin-1");
    await service.readLoyaltyHardwareId();

    service.setHardwareIdConsent(false, "admin-1");
    assert.equal(await service.readLoyaltyHardwareId(), undefined);
    service.setHardwareIdConsent(true, "admin-1");
    await service.readLoyaltyHardwareId();

    assert.equal(fetchMock.mock.calls.length, 2);
  });

  it("never writes the address to the console, even with host-capability debugging on", async () => {
    env.hostCapabilityDebug = true;
    const lines: string[] = [];
    for (const method of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ")));
    }
    service.setHardwareIdConsent(true, "admin-1");

    assert.equal(await service.readLoyaltyHardwareId(), MAC);
    assert.ok(lines.length > 0);
    assert.ok(lines.every((line) => !line.includes(MAC)), lines.join("\n"));
  });
});
