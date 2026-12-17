import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

let teardown: () => void;
let referral: typeof import("../../../src/features/loyalty/loyaltyReferral.service.js");
const fetchMock = vi.fn();
const calls: Array<{ url: string; method: string; authorization: string | null; body: unknown }> = [];

function reply(status: number, body: unknown, raw?: string) {
  const text = raw ?? JSON.stringify(body);
  return { ok: status < 400, status, text: async () => text, json: async () => JSON.parse(text), headers: new Headers() };
}

function answer(status: number, body: unknown, raw?: string) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", authorization: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    return reply(status, body, raw);
  });
}

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  (await import("../../../src/config/env.js")).env.integritasConnectBaseUrl = "https://ums.example";
  referral = await import("../../../src/features/loyalty/loyaltyReferral.service.js");
});

afterAll(() => teardown());

beforeEach(() => {
  calls.length = 0;
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: "access-1" });
  fetchMock.mockReset();
  answer(200, { success: true, data: { applied: true } });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("bindLoyaltyReferral", () => {
  it("sends the code to Integritas with this device's token", async () => {
    const result = await referral.bindLoyaltyReferral("ABCD2345");

    assert.deepEqual(result, { applied: true });
    assert.equal(calls[0].url, "https://ums.example/api/loyalty/referral/bind");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].authorization, "Bearer access-1");
    assert.deepEqual(calls[0].body, { code: "ABCD2345" });
  });

  const refusals: Array<[string, number, number]> = [
    ["invalid", 400, 400],
    ["not_found", 404, 409],
    ["own_code", 409, 409],
    ["already_set", 409, 409],
    ["too_late", 409, 409],
    ["circular", 409, 409],
    ["code_full", 409, 409],
  ];
  for (const [code, umsStatus, status] of refusals) {
    it(`passes the ${code} refusal on with its own errorCode`, async () => {
      answer(umsStatus, { success: false, message: "refused", code });

      const result = await referral.bindLoyaltyReferral("ABCD2345");

      assert.equal("refused" in result && result.refused.status, status);
      assert.equal("refused" in result && result.refused.errorCode, `referral_${code}`);
    });
  }

  it("asks to connect Integritas when this installation is not connected", async () => {
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "unauthenticated" });

    const result = await referral.bindLoyaltyReferral("ABCD2345");

    assert.equal("refused" in result && result.refused.errorCode, "integritas_not_connected");
    assert.equal(calls.length, 0);
  });

  it("retries once with a fresh token on a 401, then asks to connect", async () => {
    answer(401, { success: false, message: "expired", code: "TOKEN_EXPIRED" });
    tokens.getValidAccessToken.mockResolvedValueOnce({ ok: true, accessToken: "access-1" }).mockResolvedValueOnce({ ok: true, accessToken: "access-2" });

    const result = await referral.bindLoyaltyReferral("ABCD2345");

    assert.equal(calls[1].authorization, "Bearer access-2");
    assert.equal("refused" in result && result.refused.errorCode, "integritas_not_connected");
  });

  it("reports referrals as not switched on while Integritas has no such route", async () => {
    answer(404, null, "<html>Not found</html>");

    const result = await referral.bindLoyaltyReferral("ABCD2345");

    assert.deepEqual("refused" in result && result.refused, { status: 404, errorCode: "loyalty_not_enabled", message: "Loyalty Points are not switched on yet." });
  });

  it("reports the service as unavailable on a 5xx, no connection or a failed token refresh", async () => {
    answer(500, { success: false, message: "boom" });
    const failed = await referral.bindLoyaltyReferral("ABCD2345");
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const unreachable = await referral.bindLoyaltyReferral("ABCD2345");
    tokens.getValidAccessToken.mockRejectedValueOnce(new Error("refresh failed"));
    const noToken = await referral.bindLoyaltyReferral("ABCD2345");

    for (const result of [failed, unreachable, noToken]) assert.equal("refused" in result && result.refused.errorCode, "integritas_unavailable");
  });
});
