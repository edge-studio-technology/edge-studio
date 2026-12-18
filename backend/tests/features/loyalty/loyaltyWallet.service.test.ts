import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

const ACCESS_TOKEN = "edge-device-access-token";
const PK = `0x${"8A".repeat(32)}`;
const OTHER_PK = `0x${"3C".repeat(32)}`;
const ADDRESS = `0x${"A8".repeat(32)}`;
const MX = "MxG0858YMHSZYFKCPP5JA9W88J14GQEANFC9DGSGWQMCHCMYKP4Q1N904F9EDWG";
const CHALLENGE = "integritas-loyalty-wallet:693834f62e6db5a06d8ddfd6:0123456789abcdef0123456789abcdef";
const SIGNATURE = `0x${"AB".repeat(4125)}`;

let teardown: () => void;
let env: typeof import("../../../src/config/env.js").env;
let service: typeof import("../../../src/features/loyalty/loyaltyWallet.service.js");
const fetchMock = vi.fn();

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  env = (await import("../../../src/config/env.js")).env;
  service = await import("../../../src/features/loyalty/loyaltyWallet.service.js");
});

afterAll(() => teardown());

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: ACCESS_TOKEN });
  env.integritasConnectBaseUrl = "https://ums.example";
});

afterEach(() => vi.unstubAllGlobals());

function reply(status: number, body: unknown = {}) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body, headers: new Headers() };
}

type Answers = { minima?: (command: string) => unknown; ums?: (path: string, body: unknown) => [number, unknown] };

/** Real Minima response shapes (getaddress, scripts address:, sign) recorded on Minima 1.1.2.31. */
const ownScript = { address: ADDRESS, miniaddress: MX, publickey: PK, script: `RETURN SIGNEDBY(${PK})`, simple: true, default: true, track: true };
function minimaDefault(command: string) {
  if (command === "getaddress") return { status: true, response: { address: ADDRESS, miniaddress: MX, publickey: PK, script: ownScript.script } };
  if (command.startsWith("scripts address:")) return { status: true, response: ownScript };
  if (command.startsWith("sign ")) return { status: true, response: SIGNATURE };
  throw new Error(`unexpected Minima command ${command}`);
}
function umsDefault(path: string): [number, unknown] {
  if (path === "/api/loyalty/wallet/challenge") return [200, { success: true, data: { challenge: CHALLENGE, expiresAt: "2026-12-16T12:10:00Z" } }];
  if (path === "/api/loyalty/wallet") return [200, { success: true, data: { status: "bound", address: MX } }];
  throw new Error(`unexpected UMS path ${path}`);
}

function answer({ minima = minimaDefault, ums = umsDefault }: Answers = {}) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    if (parsed.origin === "https://ums.example") return reply(...ums(parsed.pathname, init?.body ? JSON.parse(init.body as string) : undefined));
    return reply(200, minima(decodeURIComponent(parsed.pathname.slice(1))));
  });
}

const minimaCommands = () =>
  fetchMock.mock.calls.map(([url]) => new URL(url as string)).filter((u) => u.origin !== "https://ums.example").map((u) => decodeURIComponent(u.pathname.slice(1)));
const umsCalls = () =>
  fetchMock.mock.calls
    .filter(([url]) => (url as string).startsWith("https://ums.example/"))
    .map(([url, init]) => ({
      path: new URL(url as string).pathname,
      auth: ((init as RequestInit).headers as Record<string, string>).Authorization,
      body: (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : undefined,
    }));

describe("bindLoyaltyWallet", () => {
  it("Should_SignTheUmsChallengeWithTheKeyBehindANewNodeAddress_When_NoAddressIsGiven", async () => {
    answer();

    const result = await service.bindLoyaltyWallet();

    assert.deepEqual(result, { bound: true, status: "bound", address: MX });
    const hex = Buffer.from(CHALLENGE, "utf8").toString("hex").toUpperCase();
    assert.deepEqual(minimaCommands(), ["getaddress", `sign publickey:${PK} data:0x${hex}`]);
    const [challenge, wallet] = umsCalls();
    assert.deepEqual(challenge, { path: "/api/loyalty/wallet/challenge", auth: `Bearer ${ACCESS_TOKEN}`, body: {} });
    assert.deepEqual(wallet, { path: "/api/loyalty/wallet", auth: `Bearer ${ACCESS_TOKEN}`, body: { challenge: CHALLENGE, address: MX, publicKey: PK, signature: SIGNATURE } });
  });

  it("Should_SignWithThatAddresssOwnKey_When_AnAddressOfThisNodeIsGiven", async () => {
    answer();

    const result = await service.bindLoyaltyWallet(` ${ADDRESS} `);

    assert.deepEqual(result, { bound: true, status: "bound", address: MX });
    assert.equal(minimaCommands()[0], `scripts address:${ADDRESS}`);
    assert.equal(umsCalls()[1].body.publicKey, PK);
    assert.equal(umsCalls()[1].body.address, MX);
  });

  it("Should_ReportPendingConfirmation_When_TheUmsHoldsADifferentWalletForConfirmation", async () => {
    answer({ ums: (path) => (path.endsWith("/challenge") ? umsDefault(path) : [200, { success: true, data: { status: "pending_confirmation", address: MX } }]) });

    assert.deepEqual(await service.bindLoyaltyWallet(), { bound: true, status: "pending_confirmation", address: MX });
  });

  it("Should_RefuseWithoutCallingAnything_When_TheAddressIsNotAMinimaAddress", async () => {
    answer();

    const result = await service.bindLoyaltyWallet("0x12 file:/etc/passwd");

    assert.deepEqual(result, { refused: { status: 400, errorCode: "invalid_address", message: "Enter a Minima address (Mx… or 0x…)." } });
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("Should_Refuse_When_TheAddressIsNotOneOfThisNodesWallets", async () => {
    answer({ minima: (c) => (c.startsWith("scripts") ? { status: false, error: "Script with that address not found" } : minimaDefault(c)) });

    const result = await service.bindLoyaltyWallet(ADDRESS);

    assert.equal("refused" in result && result.refused.errorCode, "wallet_not_on_this_node");
    assert.equal(umsCalls().length, 0);
  });

  it("Should_Refuse_When_TheAddressIsNotASimpleSingleKeyWallet", async () => {
    answer({ minima: (c) => (c.startsWith("scripts") ? { status: true, response: { ...ownScript, simple: false, publickey: OTHER_PK } } : minimaDefault(c)) });

    const result = await service.bindLoyaltyWallet(ADDRESS);

    assert.equal("refused" in result && result.refused.errorCode, "wallet_not_on_this_node");
    assert.equal(umsCalls().length, 0);
  });

  it("Should_RefuseWithoutCallingAnything_When_ThisInstallationIsNotConnectedToIntegritas", async () => {
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "not_connected" });
    answer();

    const result = await service.bindLoyaltyWallet();

    assert.equal("refused" in result && result.refused.errorCode, "integritas_not_connected");
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("Should_ReportNodeCannotSign_When_MinimaIsUnreachableForAGivenAddress", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://ums.example/")) return reply(...umsDefault(new URL(url).pathname));
      throw new TypeError("fetch failed");
    });

    const result = await service.bindLoyaltyWallet(ADDRESS);

    assert.equal("refused" in result && result.refused.status, 503);
    assert.equal("refused" in result && result.refused.errorCode, "node_cannot_sign");
    assert.equal(umsCalls().length, 0);
  });

  it("Should_ReportIntegritasUnavailable_When_TheTokenRefreshFails", async () => {
    tokens.getValidAccessToken.mockRejectedValue(new Error("Integritas Connect request timed out"));
    answer();

    const result = await service.bindLoyaltyWallet();

    assert.deepEqual(result, { refused: { status: 503, errorCode: "integritas_unavailable", message: "Integritas could not be reached. Try again later." } });
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("Should_WaitForASlowSign_When_TheNodeTakesLongerThanTheDefaultRpcTimeout", async () => {
    // A Raspberry Pi takes about 3.8 s to sign (measured on Minima 1.1.2.31), close to the 5 s default RPC timeout.
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        const parsed = new URL(url);
        if (parsed.origin === "https://ums.example") return Promise.resolve(reply(...umsDefault(parsed.pathname)));
        const command = decodeURIComponent(parsed.pathname.slice(1));
        if (!command.startsWith("sign ")) return Promise.resolve(reply(200, minimaDefault(command)));
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(reply(200, minimaDefault(command))), 8000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("This operation was aborted", "AbortError"));
          });
        });
      });

      const pending = service.bindLoyaltyWallet();
      await vi.advanceTimersByTimeAsync(9000);

      assert.deepEqual(await pending, { bound: true, status: "bound", address: MX });
    } finally {
      vi.useRealTimers();
    }
  });

  it("Should_ReportNodeCannotSign_When_SignFails", async () => {
    answer({ minima: (c) => (c.startsWith("sign ") ? { status: false, error: "Key not found" } : minimaDefault(c)) });

    const result = await service.bindLoyaltyWallet();

    assert.deepEqual("refused" in result && result.refused.status, 503);
    assert.equal("refused" in result && result.refused.errorCode, "node_cannot_sign");
    assert.equal(umsCalls().length, 1); // the challenge only; nothing unsigned is posted
  });

  it("Should_ReportTheVerifierUnavailable_When_TheUmsCannotCheckProofs", async () => {
    answer({
      ums: (path) =>
        path.endsWith("/challenge")
          ? umsDefault(path)
          : [503, { success: false, message: "Wallet verification is not available right now", code: "WALLET_VERIFIER_UNAVAILABLE" }],
    });

    const result = await service.bindLoyaltyWallet();

    assert.deepEqual(result, { refused: { status: 503, errorCode: "loyalty_wallet_verifier_unavailable", message: "Integritas cannot check wallet proofs right now. Try again later." } });
  });

  it("Should_ReportDeviceRevoked_When_TheUmsRejectsTheDeviceToken", async () => {
    answer({ ums: () => [401, { success: false, message: "Device revoked", code: "DEVICE_REVOKED" }] });

    const result = await service.bindLoyaltyWallet();

    assert.equal("refused" in result && result.refused.errorCode, "integritas_device_revoked");
  });

  it("Should_ReportTheUmsRefusal_When_TheUmsRejectsTheProof", async () => {
    answer({ ums: (path) => (path.endsWith("/challenge") ? umsDefault(path) : [400, { success: false, message: "The signature is not valid", code: "SIGNATURE_INVALID" }]) });

    const result = await service.bindLoyaltyWallet();

    assert.deepEqual(result, { refused: { status: 502, errorCode: "loyalty_wallet_rejected", message: "The signature is not valid" } });
  });
});
