import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

const KEY = "esk_installation-key-for-tests";
const LINK_TOKEN = "lt1.eyJzZWxsZXJJZCI6IlBBIn0.c2lnbmF0dXJl";
const ACCESS_TOKEN = "edge-device-access-token";
const OWNER = { userId: "admin-1", role: "owner" as const };

let teardown: () => void;
let env: typeof import("../../../src/config/env.js").env;
let service: typeof import("../../../src/features/marketplace/marketplaceLoyaltyLink.service.js");
const fetchMock = vi.fn();

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  env = (await import("../../../src/config/env.js")).env;
  service = await import("../../../src/features/marketplace/marketplaceLoyaltyLink.service.js");
});

afterAll(() => teardown());

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: ACCESS_TOKEN });
  env.marketplaceUrl = "https://market.example";
  env.marketplaceInstallationKey = KEY;
  env.integritasConnectBaseUrl = "https://ums.example";
});

afterEach(() => vi.unstubAllGlobals());

function reply(status: number, body: unknown = {}) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body, headers: new Headers() };
}

/** Marketplace and UMS answers by URL. */
function answer(market: [number, unknown], ums: [number, unknown] = [200, { success: true, data: { marketplaceSellerId: "PA", attributed: 2 } }]) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith("https://market.example/")) return reply(...market);
    if (url.startsWith("https://ums.example/")) return reply(...ums);
    throw new Error(`unexpected fetch ${url}`);
  });
}

function calls() {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url: url as string,
    method: (init as RequestInit).method,
    headers: (init as RequestInit).headers as Record<string, string>,
    body: (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : undefined,
  }));
}

describe("linkMarketplaceSellerToLoyalty", () => {
  it("Should_FetchTheMarketplaceTokenAndPostItToTheUms_When_BothAreConnected", async () => {
    answer([200, { token: LINK_TOKEN, expiresAt: "2026-12-15T12:10:00Z" }]);

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.deepEqual(result, { linked: true, sellerId: "PA", attributed: 2 });
    const [market, ums] = calls();
    assert.equal(market.url, "https://market.example/api/publisher/loyalty-link");
    assert.equal(market.method, "GET");
    assert.equal(market.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(market.headers["X-Edge-Studio-Role"], "owner");
    assert.equal(ums.url, "https://ums.example/api/loyalty/identities/link");
    assert.equal(ums.method, "POST");
    assert.equal(ums.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);
    assert.deepEqual(ums.body, { token: LINK_TOKEN });
  });

  it("Should_NeverReturnTheLinkToken_When_Linked", async () => {
    answer([200, { token: LINK_TOKEN }]);
    assert.ok(!JSON.stringify(await service.linkMarketplaceSellerToLoyalty(OWNER)).includes(LINK_TOKEN));
  });

  it("Should_RefuseWithoutCallingAnything_When_TheMarketplaceIsNotConfigured", async () => {
    env.marketplaceInstallationKey = "";
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.deepEqual(result, { refused: { status: 503, errorCode: "marketplace_not_configured", message: "The marketplace is not configured on this installation" } });
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it.each([
    ["unauthenticated", "integritas_not_connected"],
    ["revoked", "integritas_device_revoked"],
  ] as const)("Should_RefuseBeforeAskingTheMarketplace_When_IntegritasIs_%s", async (status, errorCode) => {
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status });
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 409);
    assert.equal(result.refused.errorCode, errorCode);
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("Should_ReturnTheMarketplaceAnswer_When_TheMarketplaceRefuses", async () => {
    answer([404, { error: "not_found" }]);
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.deepEqual(result, { status: 404, body: { error: "not_found" }, next: null });
    assert.equal(calls().length, 1);
  });

  it.each([
    ["SELLER_TAKEN", "loyalty_seller_taken"],
    ["ACCOUNT_HAS_OTHER_SELLER", "loyalty_account_has_other_seller"],
    ["TOKEN_USED", "loyalty_token_used"],
  ])("Should_RefuseWith409_When_TheUmsAnswers_%s", async (code, errorCode) => {
    answer([200, { token: LINK_TOKEN }], [409, { success: false, code, message: `UMS says ${code}` }]);
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.deepEqual(result, { refused: { status: 409, errorCode, message: `UMS says ${code}` } });
  });

  it("Should_Answer502_When_TheUmsRejectsTheMarketplaceToken", async () => {
    // Usually LOYALTY_LINK_SECRET differs between the Marketplace and the UMS.
    answer([200, { token: LINK_TOKEN }], [401, { success: false, code: "TOKEN_INVALID", message: "Invalid link token signature" }]);
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 502);
    assert.equal(result.refused.errorCode, "loyalty_link_rejected");
  });

  it("Should_Answer503_When_TheUmsCannotBeReached", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://market.example/")) return reply(200, { token: LINK_TOKEN });
      throw new TypeError("fetch failed");
    });
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 503);
    assert.equal(result.refused.errorCode, "integritas_unavailable");
  });

  it("Should_Answer502_When_TheMarketplaceAnswersWithoutAToken", async () => {
    answer([200, {}]);
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 502);
    assert.equal(calls().length, 1);
  });
});
