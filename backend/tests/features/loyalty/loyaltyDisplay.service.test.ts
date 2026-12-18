import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

type WalletFixture = Record<"none" | "linked" | "pending" | "hold", { success: true; data: unknown }>;
// The real Integritas GET /api/loyalty/wallet response, shared with integritas-website's tests.
const walletStatus: WalletFixture = JSON.parse(readFileSync(new URL("../../fixtures/loyalty/wallet-status.json", import.meta.url), "utf8"));

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

let teardown: () => void;
let display: typeof import("../../../src/features/loyalty/loyaltyDisplay.service.js");
const fetchMock = vi.fn();
const calls: Array<{ url: string; authorization: string | null }> = [];

function reply(status: number, body: unknown, raw?: string) {
  const text = raw ?? JSON.stringify(body);
  return { ok: status < 400, status, text: async () => text, json: async () => JSON.parse(text), headers: new Headers() };
}

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  (await import("../../../src/config/env.js")).env.integritasConnectBaseUrl = "https://ums.example";
  display = await import("../../../src/features/loyalty/loyaltyDisplay.service.js");
});

afterAll(() => teardown());

beforeEach(() => {
  calls.length = 0;
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: "access-1" });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
    return reply(200, { success: true, data: { from: new URL(url).pathname } });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("readLoyaltyDisplay", () => {
  it("passes the summary through with this device's token", async () => {
    const result = await display.readLoyaltyDisplay("summary");

    assert.deepEqual(result, { data: { from: "/api/loyalty/summary" } });
    assert.equal(calls[0].authorization, "Bearer access-1");
  });

  it("sends only the allowed earnings range and history paging", async () => {
    await display.readLoyaltyDisplay("earnings", { range: "90d" });
    await display.readLoyaltyDisplay("history", { page: 2, pageSize: 50 });

    assert.equal(calls[0].url, "https://ums.example/api/loyalty/earnings?range=90d");
    assert.equal(calls[1].url, "https://ums.example/api/loyalty/history?page=2&pageSize=50");
  });

  it("reads the referral page with its paging (LP-11)", async () => {
    const result = await display.readLoyaltyDisplay("referral", { page: 2, pageSize: 20 });

    assert.deepEqual(result, { data: { from: "/api/loyalty/referral" } });
    assert.equal(calls[0].url, "https://ums.example/api/loyalty/referral?page=2&pageSize=20");
  });

  it("passes the Integritas wallet status through unchanged in each state (08j, shared fixture)", async () => {
    for (const state of ["none", "linked", "pending", "hold"] as const) {
      fetchMock.mockImplementationOnce(async (url: string, init: RequestInit) => {
        calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
        return reply(200, walletStatus[state]);
      });

      assert.deepEqual(await display.readLoyaltyDisplay("wallet"), { data: walletStatus[state].data });
    }
    assert.equal(calls[0].url, "https://ums.example/api/loyalty/wallet");
  });

  it("asks to connect Integritas when this installation is not connected", async () => {
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "unauthenticated" });

    const result = await display.readLoyaltyDisplay("summary");

    assert.deepEqual("refused" in result && result.refused.errorCode, "integritas_not_connected");
    assert.equal(calls.length, 0);
  });

  it("retries once with a fresh token on a 401, then asks to connect", async () => {
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
      return reply(401, { success: false, message: "expired", code: "TOKEN_EXPIRED" });
    });
    tokens.getValidAccessToken.mockResolvedValueOnce({ ok: true, accessToken: "access-1" }).mockResolvedValueOnce({ ok: true, accessToken: "access-2" });

    const result = await display.readLoyaltyDisplay("summary");

    assert.deepEqual(tokens.getValidAccessToken.mock.calls[1], [{ forceRefresh: true }]);
    assert.equal(calls[1].authorization, "Bearer access-2");
    assert.equal("refused" in result && result.refused.status, 409);
  });

  for (const status of [403, 404, 501]) {
    it(`reports loyalty as not switched on for a ${status}`, async () => {
      fetchMock.mockResolvedValue(reply(status, null, "<html>Not here</html>"));

      const result = await display.readLoyaltyDisplay("summary");

      assert.deepEqual("refused" in result && result.refused, { status: 404, errorCode: "loyalty_not_enabled", message: "Loyalty Points are not switched on yet." });
    });
  }

  it("reports the service as unavailable when the token refresh itself fails", async () => {
    tokens.getValidAccessToken.mockRejectedValue(new Error("Integritas Connect could not be reached"));

    const result = await display.readLoyaltyDisplay("summary");

    assert.deepEqual(result, { refused: { status: 503, errorCode: "integritas_unavailable", message: "Loyalty Points could not be loaded. We'll try again." } });
    assert.equal(calls.length, 0);
  });

  it("reports the service as unavailable when the forced refresh after a 401 fails", async () => {
    tokens.getValidAccessToken.mockResolvedValueOnce({ ok: true, accessToken: "stale" }).mockRejectedValueOnce(new Error("refresh failed"));
    fetchMock.mockImplementationOnce(async (url: string, init: RequestInit) => {
      calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
      return reply(401, { success: false, error: "expired" });
    });

    const result = await display.readLoyaltyDisplay("summary");

    assert.equal("refused" in result && result.refused.errorCode, "integritas_unavailable");
  });

  it("reports the service as unavailable on a 5xx or no connection", async () => {
    fetchMock.mockResolvedValueOnce(reply(500, { success: false, message: "boom" }));
    const failed = await display.readLoyaltyDisplay("summary");
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const unreachable = await display.readLoyaltyDisplay("summary");

    for (const result of [failed, unreachable]) assert.equal("refused" in result && result.refused.errorCode, "integritas_unavailable");
  });
});
