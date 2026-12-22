import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

const PK = `0x${"8A".repeat(32)}`;
const MX = "MxG0858YMHSZYFKCPP5JA9W88J14GQEANFC9DGSGWQMCHCMYKP4Q1N904F9EDWG";
const QUOTE_ID = "6763a0f1c2b3d4e5f6a7b8c9";

/** The UMS options answer (integritas-website `getRedemptionOptions`, LP-08 08b), with Dates as JSON strings. */
const OPTIONS = {
  open: true,
  packs: [
    { lp: 1000, usd: 1, state: "available" },
    { lp: 5000, usd: 10, state: "out_of_stock" },
  ],
  blockers: [],
  review: false,
  stockReturnsAt: "2027-01-01T00:00:00.000Z",
  stockEmail: false,
  walletAddress: MX,
  declarationNeeded: false,
  nextPayoutRunAt: "2026-12-20T02:00:00.000Z",
};

let teardown: () => void;
let db: typeof import("../../../src/db/database.js").db;
let env: typeof import("../../../src/config/env.js").env;
let service: typeof import("../../../src/features/loyalty/loyaltyRedemption.service.js");
const fetchMock = vi.fn();

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  env = (await import("../../../src/config/env.js")).env;
  db = (await import("../../../src/db/database.js")).db;
  service = await import("../../../src/features/loyalty/loyaltyRedemption.service.js");
});

afterAll(() => teardown());

function reply(status: number, body: unknown, raw?: string) {
  const text = raw ?? JSON.stringify(body);
  return { ok: status < 400, status, text: async () => text, json: async () => JSON.parse(text), headers: new Headers() };
}

type Ums = (path: string, method: string, body: unknown) => ReturnType<typeof reply>;
type Minima = (command: string) => unknown;

/** Real `scripts address:` answers recorded on Minima 1.1.2.31: a tracked single-key address, and an unknown one. */
const ownScript = { status: true, response: { address: `0x${"A8".repeat(32)}`, miniaddress: MX, publickey: PK, script: `RETURN SIGNEDBY(${PK})`, simple: true, default: true, track: true } };
const unknownScript = { status: false, error: "Script not found" };

function answer(ums: Ums, minima: Minima = () => ownScript) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    if (parsed.origin === "https://ums.example") return ums(`${parsed.pathname}${parsed.search}`, init?.method ?? "GET", init?.body ? JSON.parse(init.body as string) : undefined);
    return reply(200, minima(decodeURIComponent(parsed.pathname.slice(1))));
  });
}

const umsCalls = () =>
  fetchMock.mock.calls
    .filter(([url]) => (url as string).startsWith("https://ums.example/"))
    .map(([url, init]) => ({
      path: `${new URL(url as string).pathname}${new URL(url as string).search}`,
      method: (init as RequestInit).method,
      auth: ((init as RequestInit).headers as Record<string, string>).Authorization,
      body: (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : undefined,
    }));
const minimaCommands = () =>
  fetchMock.mock.calls
    .map(([url]) => new URL(url as string))
    .filter((u) => u.origin !== "https://ums.example")
    .map((u) => decodeURIComponent(u.pathname.slice(1)));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: "access-1" });
  env.integritasConnectBaseUrl = "https://ums.example";
});

afterEach(() => vi.unstubAllGlobals());

describe("readRedemptionOptions", () => {
  it("passes the UMS options through and adds walletOnThisDevice from the node's own scripts", async () => {
    answer(() => reply(200, { success: true, data: OPTIONS }));

    const result = await service.readRedemptionOptions();

    assert.deepEqual(result, { data: { ...OPTIONS, walletOnThisDevice: true } });
    assert.deepEqual(umsCalls(), [{ path: "/api/loyalty/redemptions/options", method: "GET", auth: "Bearer access-1", body: undefined }]);
    assert.deepEqual(minimaCommands(), [`scripts address:${MX}`]);
  });

  it("says the wallet is not on this device when the node does not know the address", async () => {
    answer(
      () => reply(200, { success: true, data: OPTIONS }),
      () => unknownScript,
    );

    const result = await service.readRedemptionOptions();

    assert.equal((result as { data: { walletOnThisDevice: unknown } }).data.walletOnThisDevice, false);
  });

  it("says the wallet is not on this device for a multi-key script of this node", async () => {
    answer(
      () => reply(200, { success: true, data: OPTIONS }),
      () => ({ status: true, response: { ...ownScript.response, simple: false } }),
    );

    const result = await service.readRedemptionOptions();

    assert.equal((result as { data: { walletOnThisDevice: unknown } }).data.walletOnThisDevice, false);
  });

  it("answers walletOnThisDevice null when the node cannot be read, without failing the options", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).origin === "https://ums.example") return reply(200, { success: true, data: OPTIONS });
      throw new TypeError("fetch failed");
    });

    const result = await service.readRedemptionOptions();

    assert.equal((result as { data: { walletOnThisDevice: unknown } }).data.walletOnThisDevice, null);
  });

  it("answers walletOnThisDevice null without asking the node when no wallet is linked", async () => {
    answer(() => reply(200, { success: true, data: { ...OPTIONS, walletAddress: null } }));

    const result = await service.readRedemptionOptions();

    assert.equal((result as { data: { walletOnThisDevice: unknown } }).data.walletOnThisDevice, null);
    assert.deepEqual(minimaCommands(), []);
  });

  it("never sends a wallet address that is not a Minima address to the node", async () => {
    answer(() => reply(200, { success: true, data: { ...OPTIONS, walletAddress: "Mx1 ; quit" } }));

    const result = await service.readRedemptionOptions();

    assert.equal((result as { data: { walletOnThisDevice: unknown } }).data.walletOnThisDevice, null);
    assert.deepEqual(minimaCommands(), []);
  });

  it("answers 404 redemption_not_available while the UMS has no redemption routes (before UMS #219)", async () => {
    answer(() => reply(404, null, "<!DOCTYPE html><html>Not found</html>"));

    const result = await service.readRedemptionOptions();

    assert.deepEqual(result, { refused: { status: 404, errorCode: "redemption_not_available", message: "Redeeming is not available yet." } });
  });

  it("refreshes the token once on 401, then answers not connected", async () => {
    answer(() => reply(401, { success: false, message: "Unauthorized" }));

    const result = await service.readRedemptionOptions();

    assert.deepEqual(result, { refused: { status: 409, errorCode: "integritas_not_connected", message: "Connect this installation to Integritas to redeem Loyalty Points." } });
    assert.equal(umsCalls().length, 2);
    assert.deepEqual(tokens.getValidAccessToken.mock.calls[1], [{ forceRefresh: true }]);
  });

  it("answers not connected without calling the UMS when the device has no token", async () => {
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "not_connected" });

    const result = await service.readRedemptionOptions();

    assert.equal((result as { refused: { errorCode: string } }).refused.errorCode, "integritas_not_connected");
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("answers 503 when the token refresh cannot reach Integritas Connect", async () => {
    tokens.getValidAccessToken.mockRejectedValue(new Error("connect down"));

    const result = await service.readRedemptionOptions();

    assert.equal((result as { refused: { status: number } }).refused.status, 503);
  });

  it("answers 503 integritas_unavailable on a UMS 500 or a network failure", async () => {
    answer(() => reply(500, { success: false, message: "The redemption request failed" }));
    assert.deepEqual(await service.readRedemptionOptions(), {
      refused: { status: 503, errorCode: "integritas_unavailable", message: "Integritas could not be reached. Try again later." },
    });

    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    assert.equal(((await service.readRedemptionOptions()) as { refused: { status: number } }).refused.status, 503);
  });

  it("passes a UMS rate limit through as 429", async () => {
    answer(() => reply(429, { success: false, code: "rate_limited", message: "Too many requests; try again in a minute" }));

    const result = await service.readRedemptionOptions();

    assert.deepEqual(result, { refused: { status: 429, errorCode: "redemption_rate_limited", message: "Too many requests; try again in a minute" } });
  });
});

describe("listRedemptions", () => {
  it("passes the list and its cursor through", async () => {
    const page = { items: [{ id: QUOTE_ID, lp: 1000, minima: "3311", outputMinima: null, status: "queued" }], nextCursor: null };
    answer(() => reply(200, { success: true, data: page }));

    const listed = { data: { ...page, items: page.items.map((item) => ({ ...item, inWallet: false })) } };
    assert.deepEqual(await service.listRedemptions(), listed);
    assert.deepEqual(await service.listRedemptions(`1766000000000_${QUOTE_ID}`), listed);
    assert.deepEqual(
      umsCalls().map((call) => call.path),
      ["/api/loyalty/redemptions", `/api/loyalty/redemptions?cursor=1766000000000_${QUOTE_ID}`],
    );
  });
});

describe("listRedemptions wallet match (LP-09 09g, FR-69)", () => {
  const TX = `0x${"AB".repeat(32)}`;
  const addWalletRow = (txpowId: string, direction: string, tokenId = "0x00") =>
    db.prepare(
      "INSERT INTO wallet_transactions (txpow_id, token_id, direction, amount, token_name, counterparty, time_millis, wallet_fingerprint, synced_at) VALUES (?, ?, ?, '4000', 'Minima', NULL, 1, 'fp', 's')",
    ).run(txpowId, tokenId, direction);

  afterEach(() => db.prepare("DELETE FROM wallet_transactions").run());

  it("marks a paid redemption inWallet only when this node holds an incoming MINIMA row with its txpowId", async () => {
    const paid = { id: QUOTE_ID, lp: 1000, minima: "3311", outputMinima: "4000", status: "paid", txId: TX };
    const page = { items: [paid, { ...paid, id: "r-sending", status: "sending", txId: null }], nextCursor: null };
    answer(() => reply(200, { success: true, data: page }));

    const before = (await service.listRedemptions()) as { data: { items: Array<{ inWallet: boolean }> } };
    assert.deepEqual(before.data.items.map((item) => item.inWallet), [false, false]);

    addWalletRow(TX, "out");
    addWalletRow(TX, "in", "0xTOKEN");
    const otherRows = (await service.listRedemptions()) as { data: { items: Array<{ inWallet: boolean }> } };
    assert.deepEqual(otherRows.data.items.map((item) => item.inWallet), [false, false]);

    addWalletRow(TX.toLowerCase(), "in");
    const after = (await service.listRedemptions()) as { data: { items: Array<Record<string, unknown>> } };
    assert.deepEqual(after.data.items[0], { ...paid, inWallet: true });
    assert.equal(after.data.items[1].inWallet, false);
  });

  it("passes a refusal through without touching the list", async () => {
    answer(() => reply(409, { success: false, code: "not_open", message: "closed" }));
    assert.ok("refused" in (await service.listRedemptions()));
  });
});

describe("redemption mutations", () => {
  it("asks for a quote with only the pack", async () => {
    const quote = { quoteId: QUOTE_ID, packLp: 1000, minima: "3311", expiresAt: "2026-12-19T12:15:00.000Z", review: false };
    answer(() => reply(200, { success: true, data: quote }));

    assert.deepEqual(await service.quoteRedemption(1000), { data: quote });
    assert.deepEqual(umsCalls(), [{ path: "/api/loyalty/redemptions/quote", method: "POST", auth: "Bearer access-1", body: { packLp: 1000 } }]);
  });

  it("passes a quote refusal through with its status and code", async () => {
    answer(() => reply(409, { success: false, code: "not_enough_lp", message: "not enough lp", blockers: [] }));

    const result = await service.quoteRedemption(25000);

    assert.deepEqual(result, { refused: { status: 409, errorCode: "redemption_not_enough_lp", message: "not enough lp", blockers: [] } });
  });

  it("keeps every blocker of a quote or capture refusal", async () => {
    const blockers = [
      { code: "ping_days", until: null, have: 22, need: 30 },
      { code: "wallet_hold", until: "2026-12-20T09:05:00.000Z", have: null, need: null },
    ];
    answer(() => reply(409, { success: false, code: "ping_days", message: "ping days", blockers }));

    assert.deepEqual(await service.quoteRedemption(1000), { refused: { status: 409, errorCode: "redemption_ping_days", message: "ping days", blockers } });
    assert.deepEqual(await service.captureRedemption({ quoteId: QUOTE_ID, acknowledged: true, idempotencyKey: "es-1" }), {
      refused: { status: 409, errorCode: "redemption_ping_days", message: "ping days", blockers },
    });
  });

  it("ignores a blockers field that is not a list", async () => {
    answer(() => reply(409, { success: false, code: "paused", message: "paused", blockers: "nope" }));

    assert.deepEqual(await service.quoteRedemption(1000), { refused: { status: 409, errorCode: "redemption_paused", message: "paused" } });
  });

  it("captures with the quote, the acknowledgement and the idempotency key", async () => {
    const redemption = { id: QUOTE_ID, lp: 1000, status: "queued" };
    answer(() => reply(201, { success: true, data: redemption }));

    const result = await service.captureRedemption({ quoteId: QUOTE_ID, acknowledged: true, idempotencyKey: "es-1" });

    assert.deepEqual(result, { data: redemption });
    assert.deepEqual(umsCalls()[0].body, { quoteId: QUOTE_ID, acknowledged: true, idempotencyKey: "es-1" });
  });

  it("passes capture refusals through: 400, 404 with a code, and 409", async () => {
    for (const [status, code] of [
      [400, "acknowledgement_required"],
      [404, "quote_not_found"],
      [409, "quote_expired"],
    ] as const) {
      answer(() => reply(status, { success: false, code, message: code.replace(/_/g, " ") }));
      const result = await service.captureRedemption({ quoteId: QUOTE_ID, acknowledged: true, idempotencyKey: "es-1" });
      assert.deepEqual(result, { refused: { status, errorCode: `redemption_${code}`, message: code.replace(/_/g, " ") } });
    }
  });

  it("cancels a held redemption by id", async () => {
    answer(() => reply(200, { success: true, data: { id: QUOTE_ID, status: "cancelled" } }));

    assert.deepEqual(await service.cancelRedemption(QUOTE_ID), { data: { id: QUOTE_ID, status: "cancelled" } });
    assert.deepEqual(umsCalls()[0], { path: `/api/loyalty/redemptions/${QUOTE_ID}/cancel`, method: "POST", auth: "Bearer access-1", body: {} });
  });

  it("sends the declaration as given", async () => {
    answer(() => reply(200, { success: true, data: { declaredCountry: "SE", declaredAt: "2026-12-19T12:00:00.000Z" } }));

    const result = await service.declareRedemption({ country: "SE", adult: true, wordingVer: 1 });

    assert.deepEqual(result, { data: { declaredCountry: "SE", declaredAt: "2026-12-19T12:00:00.000Z" } });
    assert.deepEqual(umsCalls()[0], { path: "/api/loyalty/redemptions/declaration", method: "POST", auth: "Bearer access-1", body: { country: "SE", adult: true, wordingVer: 1 } });
  });

  it("passes a declaration refusal through", async () => {
    answer(() => reply(400, { success: false, code: "stale_wording", message: "The declaration has changed; reload and read it again" }));

    const result = await service.declareRedemption({ country: "SE", adult: true, wordingVer: 1 });

    assert.deepEqual(result, { refused: { status: 400, errorCode: "redemption_stale_wording", message: "The declaration has changed; reload and read it again" } });
  });

  it("asks for the stock email", async () => {
    answer(() => reply(200, { success: true, data: { asked: true } }));

    assert.deepEqual(await service.askStockEmail(), { data: { asked: true } });
    assert.deepEqual(umsCalls()[0], { path: "/api/loyalty/redemptions/stock-email", method: "POST", auth: "Bearer access-1", body: {} });
  });
});
