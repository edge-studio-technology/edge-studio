import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

let teardown: () => void;
let service: typeof import("../../../src/features/loyalty/loyaltyPortForward.service.js");
let settings: typeof import("../../../src/features/settings/settings.repository.js");
let env: typeof import("../../../src/config/env.js")["env"];

type Call = { url: string; method: string; authorization: string | null; body: unknown };
const calls: Call[] = [];
const fetchMock = vi.fn();
let ums: { status: number; body: unknown } | Error;
let hostAgent: { status: number; body: unknown } | Error;

const UMS_STATUS = {
  state: "open",
  port: 9001,
  publicAddress: "203.0.113.7",
  bonusLp: 20,
  today: { reachable: 31, needed: 48, total: 96 },
  lastCheckAt: "2026-12-18T10:15:00.000Z",
  lostSince: null,
  days: Array.from({ length: 14 }, () => "none"),
  earnedLp: 40,
};

function reply(answer: { status: number; body: unknown }) {
  const text = JSON.stringify(answer.body);
  return { ok: answer.status < 400, status: answer.status, text: async () => text, json: async () => JSON.parse(text), headers: new Headers() };
}

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  ({ env } = await import("../../../src/config/env.js"));
  env.integritasConnectBaseUrl = "https://ums.example";
  service = await import("../../../src/features/loyalty/loyaltyPortForward.service.js");
  settings = await import("../../../src/features/settings/settings.repository.js");
});

afterAll(() => teardown());

beforeEach(() => {
  calls.length = 0;
  env.hostAgentUrl = "http://host-agent";
  env.hostAgentToken = "host-token";
  for (const key of ["loyalty.portForward.setupAddress", "loyalty.portForward.hostKind", "loyalty.portForward.routerMismatch"]) settings.deleteSetting(key);
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: "access-1" });
  ums = { status: 200, body: { success: true, data: UMS_STATUS } };
  hostAgent = { status: 200, body: { localAddress: "192.168.1.23", routerAddress: "192.168.1.1" } };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", authorization: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    const answer = url.startsWith("http://host-agent") ? hostAgent : ums;
    if (answer instanceof Error) throw answer;
    return reply(answer);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const umsCalls = () => calls.filter((call) => call.url.startsWith("https://ums.example"));

describe("readPortForward", () => {
  it("reads the status from Integritas with this device's token and adds the host's addresses", async () => {
    const result = await service.readPortForward();

    assert.ok("data" in result);
    assert.deepEqual(result.data, {
      ...UMS_STATUS,
      localAddress: "192.168.1.23",
      routerAddress: "192.168.1.1",
      setupAddress: null,
      hostKind: null,
      addressChanged: false,
    });
    assert.equal(umsCalls()[0].url, "https://ums.example/api/loyalty/port-forward");
    assert.equal(umsCalls()[0].authorization, "Bearer access-1");
    assert.equal(calls.find((call) => call.url === "http://host-agent/network/addresses")?.authorization, "Bearer host-token");
  });

  it("says the device's address changed when the local address differs from the one the test passed with", async () => {
    settings.saveSetting("loyalty.portForward.setupAddress", "192.168.1.20");
    settings.saveSetting("loyalty.portForward.hostKind", "home");

    const result = await service.readPortForward();

    assert.ok("data" in result);
    assert.equal(result.data.setupAddress, "192.168.1.20");
    assert.equal(result.data.hostKind, "home");
    assert.equal(result.data.addressChanged, true);
  });

  it("does not report a changed address when the local address is unknown or the bonus is not set up", async () => {
    settings.saveSetting("loyalty.portForward.setupAddress", "192.168.1.20");
    hostAgent = { status: 200, body: { localAddress: null, routerAddress: null } };
    let result = await service.readPortForward();
    assert.ok("data" in result);
    assert.equal(result.data.addressChanged, false);

    hostAgent = { status: 200, body: { localAddress: "192.168.1.23", routerAddress: "192.168.1.1" } };
    ums = { status: 200, body: { success: true, data: { ...UMS_STATUS, state: "not_set_up" } } };
    result = await service.readPortForward();
    assert.ok("data" in result);
    assert.equal(result.data.addressChanged, false);
  });

  it("shows null addresses when the host agent is missing or fails, without failing the read", async () => {
    hostAgent = new Error("connect ECONNREFUSED");
    let result = await service.readPortForward();
    assert.ok("data" in result);
    assert.equal(result.data.localAddress, null);
    assert.equal(result.data.routerAddress, null);

    env.hostAgentToken = "";
    result = await service.readPortForward();
    assert.ok("data" in result);
    assert.equal(result.data.localAddress, null);
  });

  it("gives the not-possible state once the owner confirmed the router's internet address differs", async () => {
    settings.saveSetting("loyalty.portForward.routerMismatch", "true");

    const result = await service.readPortForward();

    assert.ok("data" in result);
    assert.equal(result.data.state, "not_possible");
  });

  it("keeps the not-possible state Integritas reports", async () => {
    ums = { status: 200, body: { success: true, data: { ...UMS_STATUS, state: "not_possible" } } };

    const result = await service.readPortForward();

    assert.ok("data" in result);
    assert.equal(result.data.state, "not_possible");
  });

  const refusals: Array<[string, () => void, number, string]> = [
    ["not connected", () => tokens.getValidAccessToken.mockResolvedValue({ ok: false }), 409, "integritas_not_connected"],
    ["a token refresh that throws", () => tokens.getValidAccessToken.mockRejectedValue(new Error("down")), 503, "integritas_unavailable"],
    ["not switched on (404)", () => (ums = { status: 404, body: { success: false, message: "Not found" } }), 404, "loyalty_not_enabled"],
    ["Integritas down (500)", () => (ums = { status: 500, body: { success: false, message: "boom" } }), 503, "integritas_unavailable"],
    ["Integritas unreachable", () => (ums = new Error("ECONNREFUSED")), 503, "integritas_unavailable"],
    ["a malformed answer", () => (ums = { status: 200, body: { success: true, data: { state: "nonsense" } } }), 503, "integritas_unavailable"],
  ];
  for (const [name, arrange, status, errorCode] of refusals) {
    it(`refuses with ${errorCode} for ${name}`, async () => {
      arrange();
      const result = await service.readPortForward();
      assert.ok("refused" in result);
      assert.equal(result.refused.status, status);
      assert.equal(result.refused.errorCode, errorCode);
    });
  }

  it("retries once with a fresh token after a 401", async () => {
    let first = true;
    fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", authorization: new Headers(init.headers).get("authorization"), body: null });
      if (url.startsWith("http://host-agent")) return reply({ status: 200, body: { localAddress: null, routerAddress: null } });
      if (first) {
        first = false;
        return reply({ status: 401, body: { success: false, message: "expired" } });
      }
      return reply({ status: 200, body: { success: true, data: UMS_STATUS } });
    });

    const result = await service.readPortForward();

    assert.ok("data" in result);
    assert.deepEqual(tokens.getValidAccessToken.mock.calls[1], [{ forceRefresh: true }]);
  });
});

describe("testPortForward", () => {
  it("sends the consent and host kind, and on success keeps the local address and host kind", async () => {
    settings.saveSetting("loyalty.portForward.routerMismatch", "true");
    ums = { status: 200, body: { success: true, data: { result: "open", state: "checking" } } };

    const result = await service.testPortForward("home", "admin-1");

    assert.deepEqual(result, { data: { result: "open", state: "checking" } });
    const post = umsCalls()[0];
    assert.equal(post.url, "https://ums.example/api/loyalty/port-forward/test");
    assert.equal(post.method, "POST");
    assert.deepEqual(post.body, { agreed: true, hostKind: "home" });
    assert.equal(settings.getSetting("loyalty.portForward.setupAddress"), "192.168.1.23");
    assert.equal(settings.getSetting("loyalty.portForward.hostKind"), "home");
    assert.equal(settings.getSetting("loyalty.portForward.routerMismatch"), "");
  });

  it("keeps the earlier setup address when the test finds the port closed", async () => {
    settings.saveSetting("loyalty.portForward.setupAddress", "192.168.1.20");
    ums = { status: 200, body: { success: true, data: { result: "closed", state: "checking" } } };

    const result = await service.testPortForward("server", "admin-1");

    assert.deepEqual(result, { data: { result: "closed", state: "checking" } });
    assert.equal(settings.getSetting("loyalty.portForward.setupAddress"), "192.168.1.20");
    assert.equal(settings.getSetting("loyalty.portForward.hostKind"), "server");
  });

  it("passes the UMS refusal code through, such as a test limit", async () => {
    ums = { status: 429, body: { success: false, message: "Too many tests. Try again later.", code: "rate_limited" } };

    const result = await service.testPortForward("home", "admin-1");

    assert.ok("refused" in result);
    assert.equal(result.refused.status, 429);
    assert.equal(result.refused.errorCode, "port_forward_rate_limited");
    assert.equal(result.refused.message, "Too many tests. Try again later.");
  });
});

describe("turnOffPortForward", () => {
  it("asks Integritas to delete the stored address and forgets the local settings", async () => {
    settings.saveSetting("loyalty.portForward.setupAddress", "192.168.1.20");
    settings.saveSetting("loyalty.portForward.hostKind", "home");
    settings.saveSetting("loyalty.portForward.routerMismatch", "true");
    ums = { status: 200, body: { success: true, data: { state: "not_set_up" } } };

    const result = await service.turnOffPortForward("admin-1");

    assert.deepEqual(result, { data: { state: "not_set_up" } });
    assert.equal(umsCalls()[0].url, "https://ums.example/api/loyalty/port-forward/off");
    assert.equal(umsCalls()[0].method, "POST");
    assert.equal(settings.getSetting("loyalty.portForward.setupAddress"), "");
    assert.equal(settings.getSetting("loyalty.portForward.hostKind"), "");
    assert.equal(settings.getSetting("loyalty.portForward.routerMismatch"), "");
  });

  it("keeps the local settings when Integritas could not turn it off", async () => {
    settings.saveSetting("loyalty.portForward.setupAddress", "192.168.1.20");
    ums = new Error("ECONNREFUSED");

    const result = await service.turnOffPortForward("admin-1");

    assert.ok("refused" in result);
    assert.equal(settings.getSetting("loyalty.portForward.setupAddress"), "192.168.1.20");
  });
});

describe("setRouterMismatch", () => {
  it("stores and clears the owner's confirmation", () => {
    service.setRouterMismatch(true, "admin-1");
    assert.equal(settings.getSetting("loyalty.portForward.routerMismatch"), "true");

    service.setRouterMismatch(false, "admin-1");
    assert.equal(settings.getSetting("loyalty.portForward.routerMismatch"), "");
  });
});
