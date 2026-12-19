import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const wallet = vi.hoisted(() => ({ bindLoyaltyWallet: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyWallet.service.js", () => wallet);
const display = vi.hoisted(() => ({ readLoyaltyDisplay: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyDisplay.service.js", () => display);
const uptime = vi.hoisted(() => ({ getLoyaltyToday: vi.fn() }));
const referral = vi.hoisted(() => ({ bindLoyaltyReferral: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyReferral.service.js", () => referral);
vi.mock("../../../src/features/loyalty/loyaltyUptime.service.js", () => uptime);
const hardware = vi.hoisted(() => ({ getHardwareIdConsent: vi.fn(), setHardwareIdConsent: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyHardwareId.service.js", () => hardware);
const portForward = vi.hoisted(() => ({ readPortForward: vi.fn(), testPortForward: vi.fn(), turnOffPortForward: vi.fn(), setRouterMismatch: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyPortForward.service.js", () => portForward);
const redemption = vi.hoisted(() => ({
  readRedemptionOptions: vi.fn(),
  listRedemptions: vi.fn(),
  quoteRedemption: vi.fn(),
  captureRedemption: vi.fn(),
  cancelRedemption: vi.fn(),
  declareRedemption: vi.fn(),
  askStockEmail: vi.fn(),
}));
vi.mock("../../../src/features/loyalty/loyaltyRedemption.service.js", () => redemption);

let server: http.Server;
let teardown: () => void;

beforeAll(async () => {
  ({ teardown } = await setupTestDatabase());
  const { loyaltyRouter } = await import("../../../src/features/loyalty/loyalty.routes.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = (req.headers["x-test-role"] as "admin" | "viewer" | undefined) ?? "admin";
    req.user = { id: `${role}-1`, displayName: role, role: role as "admin", lastLogin: null, credentialType: "password" };
    next();
  });
  app.use("/api/loyalty", loyaltyRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});

afterAll(() => {
  server.close();
  teardown();
});

beforeEach(() => {
  wallet.bindLoyaltyWallet.mockReset();
  wallet.bindLoyaltyWallet.mockResolvedValue({ bound: true, status: "bound", address: "MxG0AAA" });
});

describe("POST /api/loyalty/wallet", () => {
  it("needs an admin", async () => {
    assert.equal((await request(server).post("/api/loyalty/wallet").set("x-test-role", "viewer")).status, 403);
    assert.equal(wallet.bindLoyaltyWallet.mock.calls.length, 0);
  });

  it("binds a new node address when no address is given", async () => {
    const res = await request(server).post("/api/loyalty/wallet").send({});

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: "bound", address: "MxG0AAA" });
    assert.deepEqual(wallet.bindLoyaltyWallet.mock.calls[0], [undefined]);
  });

  it("passes the chosen address", async () => {
    await request(server).post("/api/loyalty/wallet").send({ address: "MxG0AAA" });

    assert.deepEqual(wallet.bindLoyaltyWallet.mock.calls[0], ["MxG0AAA"]);
  });

  it("answers 400 for an address that is not text", async () => {
    const res = await request(server).post("/api/loyalty/wallet").send({ address: 12 });

    assert.equal(res.status, 400);
    assert.equal(wallet.bindLoyaltyWallet.mock.calls.length, 0);
  });

  it("passes a refusal through with its status and errorCode", async () => {
    wallet.bindLoyaltyWallet.mockResolvedValue({ refused: { status: 409, errorCode: "integritas_not_connected", message: "Connect this installation to Integritas first." } });

    const res = await request(server).post("/api/loyalty/wallet").send({});

    assert.equal(res.status, 409);
    assert.equal(res.body.errorCode, "integritas_not_connected");
  });

  it("answers a dependency failure as a system error", async () => {
    wallet.bindLoyaltyWallet.mockResolvedValue({ refused: { status: 503, errorCode: "integritas_unavailable", message: "Integritas could not be reached. Try again later." } });

    const res = await request(server).post("/api/loyalty/wallet").send({});

    assert.equal(res.status, 503);
    assert.equal(res.body.errorCode, "integritas_unavailable");
  });
});

describe("GET /api/loyalty display routes", () => {
  beforeEach(() => {
    display.readLoyaltyDisplay.mockReset();
    display.readLoyaltyDisplay.mockResolvedValue({ data: { balance: { available: 120, pending: 400, held: 0 } } });
    uptime.getLoyaltyToday.mockReset();
  });

  it("lets any signed-in user read the summary", async () => {
    const res = await request(server).get("/api/loyalty/summary").set("x-test-role", "viewer");

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { balance: { available: 120, pending: 400, held: 0 } });
    assert.deepEqual(display.readLoyaltyDisplay.mock.calls[0], ["summary", {}]);
  });

  it("lets any signed-in user read the payout wallet status (08j)", async () => {
    display.readLoyaltyDisplay.mockResolvedValue({ data: { state: "linked", address: "MxG0AAA" } });

    const res = await request(server).get("/api/loyalty/wallet").set("x-test-role", "viewer");

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { state: "linked", address: "MxG0AAA" });
    assert.deepEqual(display.readLoyaltyDisplay.mock.calls[0], ["wallet", {}]);
  });

  it("passes an allowed earnings range, defaulting to 30 days", async () => {
    await request(server).get("/api/loyalty/earnings?range=12m");
    await request(server).get("/api/loyalty/earnings");

    assert.deepEqual(display.readLoyaltyDisplay.mock.calls, [["earnings", { range: "12m" }], ["earnings", { range: "30d" }]]);
  });

  it("answers 400 for a range that is not allowed", async () => {
    assert.equal((await request(server).get("/api/loyalty/earnings?range=5y")).status, 400);
    assert.equal(display.readLoyaltyDisplay.mock.calls.length, 0);
  });

  it("passes history paging, defaulting to page 1 of 20", async () => {
    await request(server).get("/api/loyalty/history?page=3&pageSize=50");
    await request(server).get("/api/loyalty/history");

    assert.deepEqual(display.readLoyaltyDisplay.mock.calls, [["history", { page: 3, pageSize: 50 }], ["history", { page: 1, pageSize: 20 }]]);
  });

  it("answers 400 for paging that is not allowed", async () => {
    assert.equal((await request(server).get("/api/loyalty/history?page=0")).status, 400);
    assert.equal((await request(server).get("/api/loyalty/history?pageSize=37")).status, 400);
  });

  it("passes a refusal through with its status and errorCode", async () => {
    display.readLoyaltyDisplay.mockResolvedValue({ refused: { status: 404, errorCode: "loyalty_not_enabled", message: "Loyalty Points are not switched on yet." } });

    const res = await request(server).get("/api/loyalty/summary");

    assert.equal(res.status, 404);
    assert.equal(res.body.errorCode, "loyalty_not_enabled");
  });

  it("returns today's uptime so far", async () => {
    uptime.getLoyaltyToday.mockReturnValue({ day: "2026-12-17", upSlots: 200, slotsSoFar: 240, uptimePct: 69, dayEndsAt: "2026-12-18T00:00:00.000Z" });

    const res = await request(server).get("/api/loyalty/today").set("x-test-role", "viewer");

    assert.equal(res.status, 200);
    assert.equal(res.body.uptimePct, 69);
  });

  it("answers 404 with today_unknown until the clock is synced", async () => {
    uptime.getLoyaltyToday.mockReturnValue(null);

    const res = await request(server).get("/api/loyalty/today");

    assert.equal(res.status, 404);
    assert.equal(res.body.errorCode, "today_unknown");
  });
});

describe("referral routes (LP-11)", () => {
  beforeEach(() => {
    display.readLoyaltyDisplay.mockReset();
    display.readLoyaltyDisplay.mockResolvedValue({ data: { code: "ABCD2345", items: [] } });
    referral.bindLoyaltyReferral.mockReset();
    referral.bindLoyaltyReferral.mockResolvedValue({ applied: true });
  });

  it("lets any signed-in user read the referral page, defaulting to page 1 of 20", async () => {
    const res = await request(server).get("/api/loyalty/referral").set("x-test-role", "viewer");
    await request(server).get("/api/loyalty/referral?page=2&pageSize=50");

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { code: "ABCD2345", items: [] });
    assert.deepEqual(display.readLoyaltyDisplay.mock.calls, [["referral", { page: 1, pageSize: 20 }], ["referral", { page: 2, pageSize: 50 }]]);
  });

  it("answers 400 for referral paging that is not allowed", async () => {
    assert.equal((await request(server).get("/api/loyalty/referral?page=0")).status, 400);
    assert.equal((await request(server).get("/api/loyalty/referral?pageSize=100")).status, 400);
    assert.equal(display.readLoyaltyDisplay.mock.calls.length, 0);
  });

  it("needs an admin to bind a code", async () => {
    assert.equal((await request(server).post("/api/loyalty/referral/bind").set("x-test-role", "viewer").send({ code: "ABCD2345" })).status, 403);
    assert.equal(referral.bindLoyaltyReferral.mock.calls.length, 0);
  });

  it("sends the code without spaces or hyphens, in capitals", async () => {
    const res = await request(server).post("/api/loyalty/referral/bind").send({ code: " abcd-2345 " });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { applied: true });
    assert.deepEqual(referral.bindLoyaltyReferral.mock.calls[0], ["ABCD2345"]);
  });

  it("answers 400 for a code that is missing, not text or too long", async () => {
    for (const code of [undefined, 12, "", "A".repeat(17)]) {
      assert.equal((await request(server).post("/api/loyalty/referral/bind").send({ code })).status, 400);
    }
    assert.equal(referral.bindLoyaltyReferral.mock.calls.length, 0);
  });

  it("passes a refusal through with its status and errorCode", async () => {
    referral.bindLoyaltyReferral.mockResolvedValue({ refused: { status: 409, errorCode: "referral_code_full", message: "This code is full" } });

    const res = await request(server).post("/api/loyalty/referral/bind").send({ code: "ABCD2345" });

    assert.equal(res.status, 409);
    assert.equal(res.body.errorCode, "referral_code_full");
  });

  it("answers an unreachable Integritas as a system error", async () => {
    referral.bindLoyaltyReferral.mockResolvedValue({ refused: { status: 503, errorCode: "integritas_unavailable", message: "The code was not confirmed." } });

    const res = await request(server).post("/api/loyalty/referral/bind").send({ code: "ABCD2345" });

    assert.equal(res.status, 503);
    assert.equal(res.body.errorCode, "integritas_unavailable");
  });
});

describe("/api/loyalty/hardware-id (FR-148 consent)", () => {
  beforeEach(() => {
    hardware.getHardwareIdConsent.mockReset();
    hardware.getHardwareIdConsent.mockReturnValue({ enabled: false, supported: true });
    hardware.setHardwareIdConsent.mockReset();
  });

  it("lets any signed-in user read the consent state, never the address", async () => {
    const res = await request(server).get("/api/loyalty/hardware-id").set("x-test-role", "viewer");

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { enabled: false, supported: true });
  });

  it("needs an admin to change it", async () => {
    assert.equal((await request(server).post("/api/loyalty/hardware-id").set("x-test-role", "viewer").send({ enabled: true })).status, 403);
    assert.equal(hardware.setHardwareIdConsent.mock.calls.length, 0);
  });

  it("stores the admin's choice with who made it", async () => {
    hardware.getHardwareIdConsent.mockReturnValue({ enabled: true, supported: true });

    const res = await request(server).post("/api/loyalty/hardware-id").send({ enabled: true });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { enabled: true, supported: true });
    assert.deepEqual(hardware.setHardwareIdConsent.mock.calls[0], [true, "admin-1"]);
  });

  it("answers 400 unless enabled is true or false", async () => {
    assert.equal((await request(server).post("/api/loyalty/hardware-id").send({ enabled: "yes" })).status, 400);
    assert.equal((await request(server).post("/api/loyalty/hardware-id").send({})).status, 400);
    assert.equal(hardware.setHardwareIdConsent.mock.calls.length, 0);
  });
});

describe("/api/loyalty/port-forward (LP-15)", () => {
  beforeEach(() => {
    for (const mock of Object.values(portForward)) mock.mockReset();
    portForward.readPortForward.mockResolvedValue({ data: { state: "open", port: 9001 } });
    portForward.testPortForward.mockResolvedValue({ data: { result: "open", state: "checking" } });
    portForward.turnOffPortForward.mockResolvedValue({ data: { state: "not_set_up" } });
  });

  it("lets any signed-in user read the status", async () => {
    const res = await request(server).get("/api/loyalty/port-forward").set("x-test-role", "viewer");

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { state: "open", port: 9001 });
  });

  it("passes a read refusal through with its status and errorCode", async () => {
    portForward.readPortForward.mockResolvedValue({ refused: { status: 503, errorCode: "integritas_unavailable", message: "Port forwarding could not be loaded." } });

    const res = await request(server).get("/api/loyalty/port-forward");

    assert.equal(res.status, 503);
    assert.equal(res.body.errorCode, "integritas_unavailable");
  });

  it("needs an admin to test, turn off or confirm the router address", async () => {
    for (const path of ["/api/loyalty/port-forward/test", "/api/loyalty/port-forward/off", "/api/loyalty/port-forward/router-mismatch"]) {
      assert.equal((await request(server).post(path).set("x-test-role", "viewer").send({ agreed: true, hostKind: "home", confirmed: true })).status, 403);
    }
    assert.equal(portForward.testPortForward.mock.calls.length, 0);
    assert.equal(portForward.turnOffPortForward.mock.calls.length, 0);
    assert.equal(portForward.setRouterMismatch.mock.calls.length, 0);
  });

  it("refuses a test without the owner's consent", async () => {
    const res = await request(server).post("/api/loyalty/port-forward/test").send({ hostKind: "home" });

    assert.equal(res.status, 400);
    assert.equal(portForward.testPortForward.mock.calls.length, 0);
  });

  it("refuses a test with an unknown host kind", async () => {
    const res = await request(server).post("/api/loyalty/port-forward/test").send({ agreed: true, hostKind: "desktop" });

    assert.equal(res.status, 400);
    assert.equal(portForward.testPortForward.mock.calls.length, 0);
  });

  it("runs the test with the host kind and the admin's id", async () => {
    const res = await request(server).post("/api/loyalty/port-forward/test").send({ agreed: true, hostKind: "server" });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { result: "open", state: "checking" });
    assert.deepEqual(portForward.testPortForward.mock.calls[0], ["server", "admin-1"]);
  });

  it("passes a test refusal through, such as the hourly test limit", async () => {
    portForward.testPortForward.mockResolvedValue({ refused: { status: 429, errorCode: "port_forward_rate_limited", message: "Too many tests." } });

    const res = await request(server).post("/api/loyalty/port-forward/test").send({ agreed: true, hostKind: "home" });

    assert.equal(res.status, 429);
    assert.equal(res.body.errorCode, "port_forward_rate_limited");
  });

  it("turns it off", async () => {
    const res = await request(server).post("/api/loyalty/port-forward/off").send({});

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { state: "not_set_up" });
    assert.deepEqual(portForward.turnOffPortForward.mock.calls[0], ["admin-1"]);
  });

  it("stores the router-address confirmation and answers with the new status", async () => {
    const res = await request(server).post("/api/loyalty/port-forward/router-mismatch").send({ confirmed: true });

    assert.equal(res.status, 200);
    assert.deepEqual(portForward.setRouterMismatch.mock.calls[0], [true, "admin-1"]);
    assert.deepEqual(res.body, { state: "open", port: 9001 });
  });

  it("refuses a router-address confirmation that is not true or false", async () => {
    const res = await request(server).post("/api/loyalty/port-forward/router-mismatch").send({ confirmed: "yes" });

    assert.equal(res.status, 400);
    assert.equal(portForward.setRouterMismatch.mock.calls.length, 0);
  });
});

describe("/api/loyalty/redemptions (LP-08 08h)", () => {
  const ID = "6763a0f1c2b3d4e5f6a7b8c9";
  beforeEach(() => {
    for (const fn of Object.values(redemption)) {
      fn.mockReset();
      fn.mockResolvedValue({ data: { ok: true } });
    }
  });

  it("lets any signed-in user read the options and the list", async () => {
    const options = await request(server).get("/api/loyalty/redemptions/options").set("x-test-role", "viewer");
    const list = await request(server).get(`/api/loyalty/redemptions?cursor=1766000000000_${ID}`).set("x-test-role", "viewer");

    assert.equal(options.status, 200);
    assert.deepEqual(options.body, { ok: true });
    assert.equal(list.status, 200);
    assert.deepEqual(redemption.listRedemptions.mock.calls[0], [`1766000000000_${ID}`]);
  });

  it("reads the first page without a cursor and refuses a malformed cursor", async () => {
    await request(server).get("/api/loyalty/redemptions");
    const bad = await request(server).get("/api/loyalty/redemptions?cursor=x;y");

    assert.deepEqual(redemption.listRedemptions.mock.calls, [[undefined]]);
    assert.equal(bad.status, 400);
  });

  it("needs an admin for every redemption mutation", async () => {
    const posts: Array<[string, object]> = [
      ["/api/loyalty/redemptions/quote", { packLp: 1000 }],
      ["/api/loyalty/redemptions", { quoteId: ID, acknowledged: true, idempotencyKey: "es-1" }],
      [`/api/loyalty/redemptions/${ID}/cancel`, {}],
      ["/api/loyalty/redemptions/declaration", { country: "SE", adult: true, wordingVer: 1 }],
      ["/api/loyalty/redemptions/stock-email", {}],
    ];
    for (const [path, body] of posts) {
      assert.equal((await request(server).post(path).set("x-test-role", "viewer").send(body)).status, 403, path);
    }
    for (const fn of Object.values(redemption)) assert.equal(fn.mock.calls.length, 0);
  });

  it("passes a quote, capture, cancel, declaration and stock-email ask to the service", async () => {
    await request(server).post("/api/loyalty/redemptions/quote").send({ packLp: 5000 });
    const capture = await request(server).post("/api/loyalty/redemptions").send({ quoteId: ID, acknowledged: true, idempotencyKey: "es-1" });
    await request(server).post(`/api/loyalty/redemptions/${ID}/cancel`);
    await request(server).post("/api/loyalty/redemptions/declaration").send({ country: "UA-43", adult: true, wordingVer: 1 });
    await request(server).post("/api/loyalty/redemptions/stock-email");

    assert.equal(capture.status, 200);
    assert.deepEqual(redemption.quoteRedemption.mock.calls[0], [5000]);
    assert.deepEqual(redemption.captureRedemption.mock.calls[0], [{ quoteId: ID, acknowledged: true, idempotencyKey: "es-1" }]);
    assert.deepEqual(redemption.cancelRedemption.mock.calls[0], [ID]);
    assert.deepEqual(redemption.declareRedemption.mock.calls[0], [{ country: "UA-43", adult: true, wordingVer: 1 }]);
    assert.equal(redemption.askStockEmail.mock.calls.length, 1);
  });

  it("passes an unticked acknowledgement through, so Integritas refuses it", async () => {
    await request(server).post("/api/loyalty/redemptions").send({ quoteId: ID, acknowledged: false, idempotencyKey: "es-1" });

    assert.deepEqual(redemption.captureRedemption.mock.calls[0], [{ quoteId: ID, acknowledged: false, idempotencyKey: "es-1" }]);
  });

  it("answers 400 for malformed bodies before calling Integritas", async () => {
    const bad: Array<[string, object]> = [
      ["/api/loyalty/redemptions/quote", { packLp: "1000" }],
      ["/api/loyalty/redemptions/quote", { packLp: 0 }],
      ["/api/loyalty/redemptions", { quoteId: "nope", acknowledged: true, idempotencyKey: "es-1" }],
      ["/api/loyalty/redemptions", { quoteId: ID, acknowledged: "yes", idempotencyKey: "es-1" }],
      ["/api/loyalty/redemptions", { quoteId: ID, acknowledged: true, idempotencyKey: "has spaces" }],
      ["/api/loyalty/redemptions/not-an-id/cancel", {}],
      ["/api/loyalty/redemptions/declaration", { country: "Sweden", adult: true, wordingVer: 1 }],
      ["/api/loyalty/redemptions/declaration", { country: "SE", adult: "yes", wordingVer: 1 }],
      ["/api/loyalty/redemptions/declaration", { country: "SE", adult: true, wordingVer: 1.5 }],
    ];
    for (const [path, body] of bad) assert.equal((await request(server).post(path).send(body)).status, 400, `${path} ${JSON.stringify(body)}`);
    for (const fn of Object.values(redemption)) assert.equal(fn.mock.calls.length, 0);
  });

  it("passes a refusal's blockers through to the browser", async () => {
    const blockers = [{ code: "weekly_limit", until: "2026-12-26T10:00:00.000Z", have: null, need: null }];
    redemption.quoteRedemption.mockResolvedValue({ refused: { status: 409, errorCode: "redemption_weekly_limit", message: "weekly limit", blockers } });

    const res = await request(server).post("/api/loyalty/redemptions/quote").send({ packLp: 1000 });

    assert.equal(res.status, 409);
    assert.equal(res.body.errorCode, "redemption_weekly_limit");
    assert.deepEqual(res.body.blockers, blockers);
  });

  it("passes a refusal through with its status and errorCode", async () => {
    redemption.captureRedemption.mockResolvedValue({ refused: { status: 409, errorCode: "redemption_quote_expired", message: "quote expired" } });
    redemption.readRedemptionOptions.mockResolvedValue({ refused: { status: 503, errorCode: "integritas_unavailable", message: "Integritas could not be reached. Try again later." } });

    const capture = await request(server).post("/api/loyalty/redemptions").send({ quoteId: ID, acknowledged: true, idempotencyKey: "es-1" });
    const options = await request(server).get("/api/loyalty/redemptions/options");

    assert.equal(capture.status, 409);
    assert.equal(capture.body.errorCode, "redemption_quote_expired");
    assert.equal(options.status, 503);
    assert.equal(options.body.errorCode, "integritas_unavailable");
  });
});
