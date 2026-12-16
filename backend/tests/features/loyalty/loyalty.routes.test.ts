import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const wallet = vi.hoisted(() => ({ bindLoyaltyWallet: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyWallet.service.js", () => wallet);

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
