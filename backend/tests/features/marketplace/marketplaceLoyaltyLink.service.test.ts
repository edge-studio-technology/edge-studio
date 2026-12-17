import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
let marketplace: typeof import("../../../src/features/marketplace/marketplace.service.js");
const fetchMock = vi.fn();

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  env = (await import("../../../src/config/env.js")).env;
  env.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loyalty-link-test-")); // the kept relay credential stays in this file
  service = await import("../../../src/features/marketplace/marketplaceLoyaltyLink.service.js");
  marketplace = await import("../../../src/features/marketplace/marketplace.service.js");
});

afterAll(() => {
  fs.rmSync(env.dataDir, { recursive: true, force: true });
  teardown();
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: ACCESS_TOKEN });
  env.marketplaceUrl = "https://market.example";
  env.marketplaceInstallationKey = KEY;
  env.integritasConnectBaseUrl = "https://ums.example";
  marketplace.resetPublisherCredentialForTests();
});

afterEach(() => vi.unstubAllGlobals());

function reply(status: number, body: unknown = {}) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body, headers: new Headers() };
}

const CHALLENGE = "edge-marketplace-loyalty-link:PA:inst-1:r4nd0m";
const NODE_KEY = "0xAABB";
const SIGNATURE = "0x5160";
type Answer = [number, unknown];
const ISSUED: Answer = [201, { challenge: CHALLENGE, expiresAt: "2026-12-17T12:05:00Z" }];

const RELAY_CREDENTIAL: Answer = [201, { relayUrl: "https://relay.example", publisherId: "PA", secret: "relay-secret" }];

/** Marketplace, Minima node and UMS answers by URL. The Marketplace answers the challenge and the token separately;
 * the relay credential names this installation's seller (PA). */
function answer(
  token: Answer,
  ums: Answer = [200, { success: true, data: { marketplaceSellerId: "PA", attributed: 2 } }],
  opts: { challenge?: Answer; keys?: Answer; sign?: Answer; credential?: Answer } = {}
) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "https://market.example/api/integration/relay-credential") return reply(...(opts.credential ?? RELAY_CREDENTIAL));
    if (url === "https://market.example/api/publisher/loyalty-link/challenge") return reply(...(opts.challenge ?? ISSUED));
    if (url === "https://market.example/api/publisher/loyalty-link") return reply(...token);
    if (url.startsWith("https://ums.example/")) return reply(...ums);
    if (url.endsWith("/keys")) return reply(...(opts.keys ?? [200, { status: true, response: { keys: [{ publickey: NODE_KEY }] } }]));
    if (decodeURIComponent(url).includes("/sign ")) return reply(...(opts.sign ?? [200, { status: true, response: SIGNATURE }]));
    throw new Error(`unexpected fetch ${url}`);
  });
}

const marketCalls = () => calls().filter((c) => c.url.startsWith("https://market.example/") && !c.url.endsWith("/relay-credential"));
const signed = () => calls().some((c) => decodeURIComponent(c.url).includes("/sign "));
const noNodeCall = () => calls().every((c) => c.url.startsWith("https://market.example/"));

function calls() {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url: url as string,
    method: (init as RequestInit).method,
    headers: (init as RequestInit).headers as Record<string, string>,
    body: (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : undefined,
  }));
}

describe("linkMarketplaceSellerToLoyalty", () => {
  it("Should_SignTheMarketplaceChallengeWithTheNodeKeyAndPostTheTokenToTheUms_When_BothAreConnected", async () => {
    answer([200, { token: LINK_TOKEN, expiresAt: "2026-12-15T12:10:00Z" }]);

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.deepEqual(result, { linked: true, sellerId: "PA", attributed: 2 });
    const [challenge, market] = marketCalls();
    assert.equal(challenge.url, "https://market.example/api/publisher/loyalty-link/challenge");
    assert.equal(challenge.method, "POST");
    assert.equal(challenge.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(challenge.headers["X-Edge-Studio-Role"], "owner");
    const signCall = calls().map((c) => decodeURIComponent(c.url)).find((url) => url.includes("/sign "))!;
    assert.ok(signCall.endsWith(`sign publickey:${NODE_KEY} data:0x${Buffer.from(CHALLENGE, "utf8").toString("hex").toUpperCase()}`));
    assert.equal(market.url, "https://market.example/api/publisher/loyalty-link");
    assert.equal(market.method, "POST");
    assert.deepEqual(market.body, { challenge: CHALLENGE, signature: SIGNATURE });
    const ums = calls().at(-1)!;
    assert.equal(ums.url, "https://ums.example/api/loyalty/identities/link");
    assert.equal(ums.method, "POST");
    assert.equal(ums.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);
    assert.deepEqual(ums.body, { token: LINK_TOKEN });
  });

  it("Should_RefuseAsMarketplaceUnavailableWithoutSigning_When_TheMarketplaceAnswers404OnTheChallengeRoute", async () => {
    answer([200, { token: LINK_TOKEN }], undefined, { challenge: [404, { error: "not_found" }] });

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.ok("refused" in result);
    assert.equal(result.refused.status, 503);
    assert.equal(result.refused.errorCode, "marketplace_unavailable");
    assert.equal(marketCalls().length, 1);
    assert.ok(!signed());
    assert.ok(!calls().some((c) => c.url.startsWith("https://ums.example/")));
  });

  it.each([
    ["another prefix", "edge-marketplace-wallet-binding:PA:r4nd0m"],
    ["another seller's id", "edge-marketplace-loyalty-link:PB:inst-1:r4nd0m"],
    ["a seller id that only starts with this one", "edge-marketplace-loyalty-link:PAX:inst-1:r4nd0m"],
    ["the prefix and nothing after it", "edge-marketplace-loyalty-link:PA:"],
    ["text for another system", "transfer 100 MINIMA to Mx999"],
  ])("Should_Refuse502WithoutCallingTheNode_When_TheChallengeHas_%s", async (_case, challenge) => {
    answer([200, { token: LINK_TOKEN }], undefined, { challenge: [201, { challenge }] });

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.ok("refused" in result);
    assert.equal(result.refused.status, 502);
    assert.equal(result.refused.errorCode, "marketplace_unexpected_challenge");
    assert.ok(noNodeCall());
    assert.equal(marketCalls().length, 1);
  });

  it("Should_Refuse502WithoutCallingTheNode_When_TheChallengeIsEmpty", async () => {
    answer([200, { token: LINK_TOKEN }], undefined, { challenge: [201, { challenge: "" }] });
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 502);
    assert.ok(noNodeCall());
    assert.equal(marketCalls().length, 1);
  });

  it("Should_Refuse503WithoutCallingTheNode_When_ThisInstallationDoesNotKnowItsSellerId", async () => {
    answer([200, { token: LINK_TOKEN }], undefined, { credential: [404, { error: "not_found" }] });

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.ok("refused" in result);
    assert.equal(result.refused.status, 503);
    assert.equal(result.refused.errorCode, "marketplace_seller_unknown");
    assert.ok(noNodeCall());
    assert.equal(marketCalls().length, 1);
  });

  it("Should_SignTheChallengeAndAskForTheSellerIdOnce_When_TheMarketplaceHasNoRelay", async () => {
    // relayUrl is null on a Marketplace without RELAY_URL; the credential still names the seller.
    answer([200, { token: LINK_TOKEN }], undefined, { credential: [201, { relayUrl: null, publisherId: "PA", secret: "relay-secret" }] });

    assert.deepEqual(await service.linkMarketplaceSellerToLoyalty(OWNER), { linked: true, sellerId: "PA", attributed: 2 });
    assert.deepEqual(await service.linkMarketplaceSellerToLoyalty(OWNER), { linked: true, sellerId: "PA", attributed: 2 });

    assert.equal(calls().filter((c) => decodeURIComponent(c.url).includes("/sign ")).length, 2);
    assert.equal(calls().filter((c) => c.url.endsWith("/relay-credential")).length, 1);
  });

  it("Should_RefuseWithBindAPayoutWalletFirst_When_TheSellerHasNoPinnedNodeKey", async () => {
    answer([200, { token: LINK_TOKEN }], undefined, { challenge: [409, { error: "payout_wallet_required", message: "Marketplace says bind a wallet" }] });

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.ok("refused" in result);
    assert.equal(result.refused.status, 409);
    assert.equal(result.refused.errorCode, "loyalty_payout_wallet_required");
    assert.match(result.refused.message, /payout wallet/i);
    assert.equal(marketCalls().length, 1);
    assert.ok(!calls().some((c) => c.url.startsWith("https://ums.example/")));
  });

  it.each([
    ["the node has no managed key", { keys: [200, { status: true, response: { keys: [] } }] as Answer }],
    ["the node cannot sign", { sign: [200, { status: false, error: "busy" }] as Answer }],
  ])("Should_Refuse503AndAskForNoToken_When_%s", async (_case, opts) => {
    answer([200, { token: LINK_TOKEN }], undefined, opts);

    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);

    assert.ok("refused" in result);
    assert.equal(result.refused.status, 503);
    assert.equal(result.refused.errorCode, "node_cannot_sign");
    assert.equal(marketCalls().length, 1);
  });

  it("Should_ReturnTheMarketplaceAnswer_When_TheMarketplaceRefusesTheSignature", async () => {
    answer([403, { error: "signature_invalid", message: "Not the pinned key" }]);
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.deepEqual(result, { status: 403, body: { error: "signature_invalid", message: "Not the pinned key" }, next: null });
    assert.ok(!calls().some((c) => c.url.startsWith("https://ums.example/")));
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

  it("Should_ReturnTheMarketplaceAnswer_When_TheMarketplaceRefusesTheChallenge", async () => {
    answer([200, { token: LINK_TOKEN }], undefined, { challenge: [403, { error: "forbidden" }] });
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.deepEqual(result, { status: 403, body: { error: "forbidden" }, next: null });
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
      if (url === "https://market.example/api/integration/relay-credential") return reply(...RELAY_CREDENTIAL);
      if (url === "https://market.example/api/publisher/loyalty-link/challenge") return reply(...ISSUED);
      if (url.startsWith("https://market.example/")) return reply(200, { token: LINK_TOKEN });
      if (url.endsWith("/keys")) return reply(200, { status: true, response: { keys: [{ publickey: NODE_KEY }] } });
      if (decodeURIComponent(url).includes("/sign ")) return reply(200, { status: true, response: SIGNATURE });
      throw new TypeError("fetch failed");
    });
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 503);
    assert.equal(result.refused.errorCode, "integritas_unavailable");
  });

  it("Should_Answer502WithoutSigning_When_TheMarketplaceAnswersWithoutAChallenge", async () => {
    answer([200, { token: LINK_TOKEN }], undefined, { challenge: [201, {}] });
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 502);
    assert.equal(result.refused.errorCode, "marketplace_bad_response");
    assert.equal(calls().length, 1);
  });

  it("Should_Answer502_When_TheMarketplaceAnswersWithoutAToken", async () => {
    answer([200, {}]);
    const result = await service.linkMarketplaceSellerToLoyalty(OWNER);
    assert.ok("refused" in result);
    assert.equal(result.refused.status, 502);
    assert.ok(!calls().some((c) => c.url.startsWith("https://ums.example/")));
  });
});
