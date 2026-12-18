import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const KEY = "esk_installation-key-for-route-tests";
const SECRET = "delivery-secret-for-route-tests-0123456789"; // at least 32 characters

let teardown: () => void;
let env: typeof import("../../../src/config/env.js").env;
let app: express.Express;
let server: http.Server;
const fetchMock = vi.fn();

beforeAll(async () => {
  teardown = (await setupTestDatabase()).teardown;
  env = (await import("../../../src/config/env.js")).env;
  const { marketplaceDeliveryRouter, marketplaceRouter } = await import("../../../src/features/marketplace/marketplace.routes.js");
  app = express();
  app.use(express.json());
  app.use("/api/marketplace/delivery", marketplaceDeliveryRouter);
  app.use((req, _res, next) => {
    // An admin unless a test asks for another Edge Studio role (x-test-role), to check the role gates.
    const role = (req.headers["x-test-role"] as "admin" | "viewer" | undefined) ?? "admin";
    // Edge Studio has only admins today (UserRole); a non-admin is cast to prove the gates hold for any other role.
    req.user = { id: `${role}-1`, displayName: role, role: role as "admin", lastLogin: null, credentialType: "password" };
    next();
  });
  app.use("/api/marketplace", marketplaceRouter);
  // One server bound to 127.0.0.1 for the whole file. supertest's own throwaway server listens on every interface
  // while its requests go to 127.0.0.1, so a local process holding the same port number on 127.0.0.1 alone could
  // answer instead (rare 401/404 with an empty body, seen 2026-11-19).
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});

afterAll(() => {
  server.close();
  teardown();
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  env.marketplaceUrl = "https://market.example";
  env.marketplaceInstallationKey = KEY;
  env.marketplaceDeliverySecret = SECRET;
});

afterEach(() => vi.unstubAllGlobals());

function reply(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body), headers: new Headers(headers) };
}

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init.method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined };
}

describe("status", () => {
  it("says whether the marketplace is configured and the mapped role, never the key or secret", async () => {
    const response = await request(server).get("/api/marketplace/status");
    assert.deepEqual(response.body, { configured: true, url: "https://market.example", role: "owner", source: "env", sellerId: null });
    assert.equal(JSON.stringify(response.body).includes(KEY), false);
    assert.equal(JSON.stringify(response.body).includes(SECRET), false);

    env.marketplaceInstallationKey = "";
    assert.deepEqual((await request(server).get("/api/marketplace/status")).body, { configured: false, url: null, role: "owner", source: "none", sellerId: null });
  });
});

// Connecting Edge Studio to the marketplace from the app: the admin pastes the installation key; the marketplace
// confirms it before anything is saved. An installation whose environment sets the key keeps it (read-only here).
describe("connect to the marketplace in the app", () => {
  const APP_KEY = "esk_pasted-in-the-app-0123456789";
  const connect = (body: unknown) => request(server).put("/api/marketplace/connection").send(body as object);
  const status = async () => (await request(server).get("/api/marketplace/status")).body;
  beforeEach(() => {
    env.marketplaceUrl = "";
    env.marketplaceInstallationKey = "";
  });
  afterEach(async () => {
    (await import("../../../src/features/marketplace/marketplaceConnection.service.js")).clearMarketplaceConnection();
    (await import("../../../src/features/marketplace/marketplace.service.js")).resetPublisherCredentialForTests();
  });

  it("checks the key with the marketplace, saves it, and uses it from then on without ever returning it", async () => {
    fetchMock.mockResolvedValue(reply(200, []));
    const response = await connect({ url: "https://market.example/", key: ` ${APP_KEY} ` });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { configured: true, url: "https://market.example", role: "owner", source: "app", sellerId: null });
    assert.equal(JSON.stringify(response.body).includes(APP_KEY), false);
    const checked = lastCall();
    assert.match(checked.url, /^https:\/\/market\.example\/api\/publisher\/listings/);
    assert.equal(checked.headers.Authorization, `Bearer ${APP_KEY}`);
    await request(server).get("/api/marketplace/publisher/listings").expect(200);
    assert.equal(lastCall().headers.Authorization, `Bearer ${APP_KEY}`);
  });

  it("saves nothing when the marketplace refuses the key or cannot be reached", async () => {
    fetchMock.mockResolvedValue(reply(401, { error: "unauthenticated" }));
    const refused = await connect({ url: "https://market.example", key: APP_KEY });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.errorCode, "marketplace_key_refused");
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    assert.equal((await connect({ url: "https://market.example", key: APP_KEY })).status, 503);
    assert.equal((await status()).source, "none");
  });

  it("refuses a bad address or key, a non-admin, and a change to a key the installation sets", async () => {
    fetchMock.mockResolvedValue(reply(200, []));
    for (const body of [{ url: "http://market.example", key: APP_KEY }, { url: "nonsense", key: APP_KEY }, { url: "https://market.example", key: "" }, { url: "https://market.example", key: "two words" }, { url: "https://market.example", key: "x".repeat(513) }, {}]) {
      assert.equal((await connect(body)).status, 400, JSON.stringify(body).slice(0, 60));
    }
    assert.equal((await connect({ url: "https://market.example", key: APP_KEY }).set("x-test-role", "viewer")).status, 403);
    assert.equal((await request(server).delete("/api/marketplace/connection").set("x-test-role", "viewer")).status, 403);
    assert.equal(fetchMock.mock.calls.length, 0);
    env.marketplaceUrl = "https://market.example";
    env.marketplaceInstallationKey = KEY;
    assert.equal((await connect({ url: "https://market.example", key: APP_KEY })).status, 409);
    assert.equal((await request(server).delete("/api/marketplace/connection")).status, 409);
  });

  it("never keeps a relay credential that arrives after the key changed", async () => {
    const service = await import("../../../src/features/marketplace/marketplace.service.js");
    fetchMock.mockResolvedValue(reply(200, []));
    await connect({ url: "https://market.example", key: APP_KEY }).expect(200);
    let answerCredential: (value: unknown) => void = () => {};
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/api/integration/relay-credential")
        ? new Promise((resolve) => (answerCredential = resolve))
        : reply(200, []),
    );
    const pending = service.getPublisherConfig();
    await vi.waitFor(() => assert.ok(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/relay-credential"))));
    await connect({ url: "https://market.example", key: "esk_another-seller-key" }).expect(200);
    answerCredential(reply(201, { relayUrl: "https://relay.example", publisherId: "OldSeller", secret: "relay-secret-0123456789abcdef0123456789" }));
    assert.equal((await pending).relay, null);
    assert.equal(fs.existsSync(service.publisherCredentialFile()), false);
    assert.equal((await status()).sellerId, null);
  });

  it("drops the relay credential of the previous key, names the seller once the publisher has one, and disconnects", async () => {
    const service = await import("../../../src/features/marketplace/marketplace.service.js");
    fs.mkdirSync(path.dirname(service.publisherCredentialFile()), { recursive: true });
    fs.writeFileSync(service.publisherCredentialFile(), "{}\n");
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/api/integration/relay-credential")
        ? reply(201, { relayUrl: "https://relay.example", publisherId: "PrimeData", secret: "relay-secret-0123456789abcdef0123456789" })
        : reply(200, []),
    );
    await connect({ url: "https://market.example", key: APP_KEY }).expect(200);
    assert.equal(fs.existsSync(service.publisherCredentialFile()), false);

    const config = await request(server).get("/api/marketplace/delivery/publisher-config").set("Authorization", `Bearer ${SECRET}`).expect(200);
    assert.equal(config.body.marketplaceUrl, "https://market.example");
    assert.equal(config.body.relay.publisherId, "PrimeData");
    assert.equal((await status()).sellerId, "PrimeData");

    const gone = await request(server).delete("/api/marketplace/connection");
    assert.equal(gone.status, 200);
    assert.deepEqual(gone.body, { configured: false, url: null, role: "owner", source: "none", sellerId: null });
    // The publisher keeps running, idle: nothing to serve and no marketplace, so every access check fails.
    const idle = await request(server).get("/api/marketplace/delivery/publisher-config").set("Authorization", `Bearer ${SECRET}`);
    assert.deepEqual([idle.status, idle.body], [200, { relay: null, sources: [], streams: {}, files: {}, marketplaceUrl: null }]);
  });
});

describe("TC-FR01-06 marketplace unreachable", () => {
  it("TC-FR01-06 Module loads when the marketplace backend is unreachable: the proxy answers a clean 503", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const response = await request(server).get("/api/marketplace/publisher/listings");
    assert.equal(response.status, 503);
    assert.equal(response.body.error, "Marketplace service unavailable");
    assert.equal(response.body.errorCode, "marketplace_unavailable");
    assert.equal(JSON.stringify(response.body).includes(KEY), false);

    // The rest of the backend keeps answering.
    fetchMock.mockResolvedValue(reply(200, []));
    assert.equal((await request(server).get("/api/marketplace/publisher/listings")).status, 200);
  });

  it("TC-FR01-06 a marketplace 5xx is reported as unavailable too", async () => {
    fetchMock.mockResolvedValue(reply(503, { error: "edge_studio_unavailable" }));
    const response = await request(server).get("/api/marketplace/publisher/sources");
    assert.equal(response.status, 503);
    assert.equal(response.body.errorCode, "marketplace_unavailable");
  });

  it("answers 503 not configured without calling out when there is no key", async () => {
    env.marketplaceInstallationKey = "";
    const response = await request(server).get("/api/marketplace/catalogue");
    assert.equal(response.status, 503);
    assert.equal(response.body.errorCode, "marketplace_not_configured");
    assert.equal(fetchMock.mock.calls.length, 0);
  });
});

describe("publisher proxy", () => {
  it("TC-FR01-04 calls the marketplace as owner for the signed-in admin", async () => {
    fetchMock.mockResolvedValue(reply(200, [{ id: "SRC-1", selectable: true }]));
    const response = await request(server).get("/api/marketplace/publisher/sources");
    assert.deepEqual(response.body, [{ id: "SRC-1", selectable: true }]);
    const call = lastCall();
    assert.equal(call.url, "https://market.example/api/publisher/sources?limit=100"); // the marketplace pages lists; its largest page
    assert.equal(call.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(call.headers["X-Edge-Studio-User"], "admin-1");
    assert.equal(call.headers["X-Edge-Studio-Role"], "owner");
  });

  it("forwards listing create, edit and transitions, sending only `to` (and the accepted declaration version) for a transition", async () => {
    fetchMock.mockResolvedValue(reply(201, { id: "L 1" }));
    const created = await request(server).post("/api/marketplace/publisher/listings").send({ type: "file", billing: "one_off", title: "T" });
    assert.equal(created.status, 201);
    assert.deepEqual(lastCall().body, { type: "file", billing: "one_off", title: "T" });

    fetchMock.mockResolvedValue(reply(200, { id: "L 1" }));
    await request(server).patch("/api/marketplace/publisher/listings/L%201").send({ title: "U" });
    assert.equal(lastCall().method, "PATCH");
    assert.equal(lastCall().url, "https://market.example/api/publisher/listings/L%201");

    // A publish is followed by a payout-wallet check (A15), so the transition is found among the calls.
    const lastTransition = () => {
      const [url, init] = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/transitions")).at(-1) as [string, RequestInit];
      return { url, body: JSON.parse(init.body as string) };
    };
    await request(server).post("/api/marketplace/publisher/listings/L%201/transitions").send({ to: "published", payoutWallet: "MxOTHER" });
    assert.equal(lastTransition().url, "https://market.example/api/publisher/listings/L%201/transitions");
    assert.deepEqual(lastTransition().body, { to: "published" });
    // X-05: the version of the rights declaration the user accepted travels with a publish, and nothing else.
    await request(server).post("/api/marketplace/publisher/listings/L%201/transitions").send({ to: "published", acceptDeclaration: 2, payoutWallet: "MxOTHER" });
    assert.deepEqual(lastTransition().body, { to: "published", acceptDeclaration: 2 });
    await request(server).post("/api/marketplace/publisher/listings/L%201/transitions").send({ to: "published", acceptDeclaration: "2" });
    assert.deepEqual(lastTransition().body, { to: "published" });

    fetchMock.mockResolvedValue(reply(200, { version: 2, text: "T" }));
    const declaration = await request(server).get("/api/marketplace/publisher/rights-declaration");
    assert.deepEqual(declaration.body, { version: 2, text: "T" });
    assert.equal(lastCall().url, "https://market.example/api/publisher/rights-declaration");
  });

  it("passes marketplace 4xx errors through with a readable message and a marketplace errorCode", async () => {
    fetchMock.mockResolvedValue(reply(422, { error: "validation", field: "title" }));
    const invalid = await request(server).post("/api/marketplace/publisher/listings").send({});
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.error, "The marketplace rejected the title field.");
    assert.equal(invalid.body.field, "title");
    assert.equal(invalid.body.errorCode, "marketplace_validation");

    fetchMock.mockResolvedValue(reply(401, { error: "unauthenticated" }));
    const revoked = await request(server).get("/api/marketplace/publisher/earnings");
    assert.equal(revoked.status, 401);
    assert.equal(revoked.body.errorCode, "marketplace_unauthenticated");

    fetchMock.mockResolvedValue(reply(422, { error: "source_not_verified", message: "This source is not Integritas-verified." }));
    assert.equal((await request(server).post("/api/marketplace/publisher/listings/L1/transitions").send({ to: "published" })).body.error, "This source is not Integritas-verified.");

    fetchMock.mockResolvedValue(reply(409, "conflict"));
    assert.equal((await request(server).post("/api/marketplace/publisher/listings/L1/transitions").send({ to: "paused" })).body.error, "The marketplace refused the request (error).");
  });
});

describe("catalogue proxy", () => {
  // The marketplace pages its lists (stage review 2026-11-19): the proxy reads every page, so the in-app catalogue is
  // the same as the website's however long it is.
  it("reads every page of a list from the marketplace", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(reply(200, [{ id: "L1" }, { id: "L2" }], { "X-Next-Cursor": "c1" }));
    fetchMock.mockResolvedValueOnce(reply(200, [{ id: "L3" }]));
    const res = await request(server).get("/api/marketplace/catalogue").query({ q: "soil" });
    assert.deepEqual(res.body, [{ id: "L1" }, { id: "L2" }, { id: "L3" }]);
    assert.equal(fetchMock.mock.calls[1][0], "https://market.example/api/catalogue?q=soil&limit=100&cursor=c1");
  });

  it("forwards only the catalogue's filters (keyword, category, type, country, format)", async () => {
    fetchMock.mockResolvedValue(reply(200, []));
    await request(server).get("/api/marketplace/catalogue").query({ q: "soil", category: "Energy consumption", type: "file", limit: "9" });
    assert.equal(lastCall().url, "https://market.example/api/catalogue?q=soil&category=Energy+consumption&type=file&limit=100");
    await request(server).get("/api/marketplace/catalogue?country=DE&country=FR&format=CSV&secret=x");
    assert.equal(lastCall().url, "https://market.example/api/catalogue?country=DE&country=FR&format=CSV&limit=100");

    await request(server).get("/api/marketplace/catalogue");
    assert.equal(lastCall().url, "https://market.example/api/catalogue?limit=100");

    fetchMock.mockResolvedValue(reply(200, { id: "L1", live: { delivery: "online" } }));
    const detail = await request(server).get("/api/marketplace/catalogue/L1");
    assert.equal(detail.body.live.delivery, "online");
  });
});

describe("delivery service relay", () => {
  const auth = `Bearer ${SECRET}`;

  it("refuses calls without the delivery secret", async () => {
    for (const header of [undefined, "Bearer wrong", SECRET]) {
      const call = request(server).post("/api/marketplace/delivery/sources/SRC-1/heartbeat").send({});
      const response = await (header ? call.set("Authorization", header) : call);
      assert.equal(response.status, 401);
    }
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("ADR 0046 serves the publisher's configuration only with the delivery secret, and 503 when the marketplace is down", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/api/integration/relay-credential")
        ? reply(201, { relayUrl: "https://relay.example", publisherId: "seller-1", secret: "relay-secret-0123456789abcdef0123456789" })
        : reply(200, []),
    );
    assert.equal((await request(server).get("/api/marketplace/delivery/publisher-config")).status, 401);
    const ok = await request(server).get("/api/marketplace/delivery/publisher-config").set("Authorization", auth);
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(ok.body).sort(), ["files", "marketplaceUrl", "relay", "sources", "streams"]);
    fetchMock.mockResolvedValue(reply(502, {}));
    assert.equal((await request(server).get("/api/marketplace/delivery/publisher-config").set("Authorization", auth)).status, 503);
    (await import("../../../src/features/marketplace/marketplace.service.js")).resetPublisherCredentialForTests();
  });

  it("forwards a heartbeat as publisher with the decoded-then-encoded source id", async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    const response = await request(server)
      .post("/api/marketplace/delivery/sources/src%3A1/heartbeat")
      .set("Authorization", auth)
      .send({ lastDataAt: "2026-11-18T10:00:00.000Z", extra: "dropped" });
    assert.equal(response.status, 200);
    const call = lastCall();
    assert.equal(call.url, "https://market.example/api/integration/sources/src%3A1/heartbeat");
    assert.equal(call.method, "POST");
    assert.equal(call.headers["X-Edge-Studio-Role"], "publisher");
    assert.equal(call.headers["X-Edge-Studio-User"], "edge-studio");
    // A19: with no data file kept here, the heartbeat says so (an empty list), so no file listing shows online.
    assert.deepEqual(call.body, { lastDataAt: "2026-11-18T10:00:00.000Z", files: [] });
  });

  it("forwards an address change as owner, and null clears it", async () => {
    fetchMock.mockResolvedValue(reply(200, { address: "https://seller.example:8443" }));
    await request(server).put("/api/marketplace/delivery/sources/SRC-1/address").set("Authorization", auth).send({ address: "https://seller.example:8443" });
    assert.equal(lastCall().url, "https://market.example/api/integration/sources/SRC-1/delivery");
    assert.equal(lastCall().method, "PUT");
    assert.equal(lastCall().headers["X-Edge-Studio-Role"], "owner");
    assert.deepEqual(lastCall().body, { address: "https://seller.example:8443" });

    fetchMock.mockResolvedValue(reply(200, { address: null }));
    await request(server).put("/api/marketplace/delivery/sources/SRC-1/address").set("Authorization", auth).send({ address: null });
    assert.deepEqual(lastCall().body, { address: null });
  });

  it("rejects a malformed address locally and passes marketplace 4xx through", async () => {
    const malformed = await request(server).put("/api/marketplace/delivery/sources/SRC-1/address").set("Authorization", auth).send({ address: 42 });
    assert.equal(malformed.status, 400);
    assert.equal(fetchMock.mock.calls.length, 0);

    fetchMock.mockResolvedValue(reply(404, { error: "not_found" }));
    const missing = await request(server).post("/api/marketplace/delivery/sources/SRC-9/heartbeat").set("Authorization", auth).send({});
    assert.equal(missing.status, 404);

    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const down = await request(server).post("/api/marketplace/delivery/sources/SRC-1/heartbeat").set("Authorization", auth).send({});
    assert.equal(down.status, 503);
  });
});

// From the security review of this branch: findings and their regression tests.
describe("review: path safety and the delivery gate", () => {
  it("refuses an id made of dots or path characters with 400 and never calls the marketplace", async () => {
    // Sent raw over a socket: an HTTP client library would normalise "%2E%2E" away itself, an attacker's would not.
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as import("node:net").AddressInfo).port;
    const raw = (method: string, path: string, headers: Record<string, string> = {}) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path, headers: { "Content-Type": "application/json", ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(method === "GET" ? undefined : JSON.stringify({ to: "published", address: null, title: "x" }));
      });
    const auth = { Authorization: `Bearer ${SECRET}` };
    try {
      const statuses = [
        await raw("GET", "/api/marketplace/catalogue/%2E%2E"),
        await raw("GET", "/api/marketplace/catalogue/%2e"),
        await raw("PATCH", "/api/marketplace/publisher/listings/%2E%2E"),
        await raw("POST", "/api/marketplace/publisher/listings/%2E/transitions"),
        await raw("POST", "/api/marketplace/delivery/sources/%2E%2E/heartbeat", auth),
        await raw("PUT", "/api/marketplace/delivery/sources/%2E%2E/address", auth),
        await raw("GET", "/api/marketplace/catalogue/a%2Fb"),
      ];
      assert.deepEqual(statuses, [400, 400, 400, 400, 400, 400, 400]);
      assert.equal(fetchMock.mock.calls.length, 0);
    } finally {
      server.close();
    }
  });

  it("refuses every delivery call while the configured secret is shorter than 32 characters", async () => {
    env.marketplaceDeliverySecret = "short-secret";
    const response = await request(server).post("/api/marketplace/delivery/sources/SRC-1/heartbeat").set("Authorization", "Bearer short-secret").send({});
    assert.equal(response.status, 401);
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("never follows a redirect with the installation key", async () => {
    fetchMock.mockResolvedValue(reply(200, []));
    await request(server).get("/api/marketplace/publisher/listings");
    assert.equal((fetchMock.mock.calls.at(-1)![1] as RequestInit).redirect, "error");
  });
});

// Funded data quests (#1380): the publisher's side, through a fixed allowlist of quest calls.
describe("quests proxy", () => {
  it("reads open quests and the publisher's own slot requests whole, and one quest", async () => {
    fetchMock.mockResolvedValue(reply(200, [{ id: "Q1" }]));
    assert.deepEqual((await request(server).get("/api/marketplace/quests")).body, [{ id: "Q1" }]);
    assert.match(lastCall().url, /^https:\/\/market\.example\/api\/quests\?limit=100$/);
    await request(server).get("/api/marketplace/quests/claims/mine");
    assert.match(lastCall().url, /^https:\/\/market\.example\/api\/quests\/claims\/mine\?limit=100$/);
    fetchMock.mockResolvedValue(reply(200, { id: "Q1" }));
    await request(server).get("/api/marketplace/quests/Q1");
    assert.equal(lastCall().url, "https://market.example/api/quests/Q1");
  });

  it("forwards only the fields each action needs, as the signed-in user", async () => {
    fetchMock.mockResolvedValue(reply(201, { claimId: "C1" }));
    await request(server).post("/api/marketplace/quests/Q1/claims").send({ sourceId: "S1", idempotencyKey: "k1", sellerId: "someone-else" }).expect(201);
    assert.equal(lastCall().url, "https://market.example/api/quests/Q1/claims");
    assert.deepEqual(lastCall().body, { sourceId: "S1", idempotencyKey: "k1" });
    fetchMock.mockResolvedValue(reply(200, { slot: 2 }));
    await request(server).post("/api/marketplace/quests/Q1/slots/2/collection").send({ anything: 1 }).expect(200);
    assert.equal(lastCall().url, "https://market.example/api/quests/Q1/slots/2/collection");
    fetchMock.mockResolvedValue(reply(201, {}));
    await request(server).post("/api/marketplace/quests/Q1/slots/2/disputes").send({ reason: "Readings repeat.", extra: true }).expect(201);
    assert.deepEqual(lastCall().body, { reason: "Readings repeat." });
  });

  it("refuses a slot that is not a whole number, before anything is forwarded", async () => {
    const response = await request(server).post("/api/marketplace/quests/Q1/slots/..%2F1/collection");
    assert.equal(response.status, 400);
    assert.equal(fetchMock.mock.calls.length, 0);
  });
});

// #1380: a quest delivery. The publisher's file is fingerprinted (SHA3-256), counted per device from its own rows,
// and its manifest signed by this node's managed Minima key exactly as the marketplace checks it (src/domain/quest.ts there).
describe("quest delivery", () => {
  const NDJSON = '{"device_id":"dev-b","t":1}\n{"device_id":"dev-a","t":2}\n{"device_id":"dev-a","t":3}\n';
  const sha3 = (text: string) => crypto.createHash("sha3-256").update(text).digest("hex") as string;
  // A Minima node answers `sign` with the signature itself as `response` (checked live on 1.1.2.6 and 1.1.2.31).
  function nodeAndMarket(sign: unknown = { status: true, response: "0x5160" }) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/keys")) return reply(200, { status: true, response: { keys: [{ publickey: "0xAABB" }] } });
      if (url.includes("sign%20") || decodeURIComponent(url).includes("/sign ")) return reply(200, sign);
      if (url.endsWith("/api/quests/Q1") && (!init?.method || init.method === "GET")) return reply(200, { id: "Q1", version: 2 });
      if (url.endsWith("/api/quests/Q1/submissions")) return reply(201, { id: "SUB1", status: "submitted" });
      return reply(404, {});
    });
  }

  it("fingerprints the file, counts its rows per device, signs the manifest with the node key and submits it", async () => {
    nodeAndMarket();
    const response = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(NDJSON), "readings.ndjson");
    assert.equal(response.status, 201);
    const fingerprint = sha3(NDJSON);
    const counts = { "dev-a": 2, "dev-b": 1 };
    const text = `edge-marketplace-quest-manifest:${JSON.stringify({ questId: "Q1", questVersion: 2, slot: 2, fingerprint, counts })}`;
    const signCall = fetchMock.mock.calls.map(([url]) => decodeURIComponent(String(url))).find((url) => url.includes("/sign "))!;
    assert.ok(signCall.endsWith(`sign publickey:0xAABB data:0x${Buffer.from(text, "utf8").toString("hex").toUpperCase()}`));
    assert.deepEqual(lastCall().body, { slot: 2, questVersion: 2, sourceId: "SRC-V", fingerprint, manifest: { counts, signature: "0x5160" } });
    assert.equal(response.body.submissionId, "SUB1");
    assert.deepEqual(response.body.counts, counts);
    const entry = response.body.deliveryConfig["quest-SUB1"];
    assert.equal(entry.fingerprint, fingerprint);
    assert.equal(fs.readFileSync(entry.path, "utf8"), NDJSON); // kept where the delivery service can serve it
    // The delivery service finds accepted deliveries through this index beside the files (by file name, not path).
    const indexFile = path.join(path.dirname(entry.path), "quest-deliveries.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(indexFile, "utf8"))["quest-SUB1"], { file: path.basename(entry.path), fingerprint });

    // Review: the same bytes submitted again for that slot are refused by the marketplace; the file the first,
    // live delivery serves must survive that failure.
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/keys")) return reply(200, { status: true, response: { keys: [{ publickey: "0xAABB" }] } });
      if (url.includes("sign%20") || decodeURIComponent(url).includes("/sign ")) return reply(200, { status: true, response: "0x5160" });
      if (url.endsWith("/api/quests/Q1") && (!init?.method || init.method === "GET")) return reply(200, { id: "Q1", version: 2 });
      return reply(409, { error: "already_submitted" });
    });
    const again = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(NDJSON), "readings.ndjson");
    assert.equal(again.status, 409);
    assert.equal(fs.readFileSync(entry.path, "utf8"), NDJSON);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(indexFile, "utf8"))), ["quest-SUB1"]); // a refusal adds nothing
    fs.rmSync(entry.path, { force: true }); // this test's file
    fs.rmSync(indexFile, { force: true });
  });

  it("after a lost answer, retrying the same file recovers: the submission's id and the kept file's entry come back", async () => {
    let lost = true;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/keys")) return reply(200, { status: true, response: { keys: [{ publickey: "0xAABB" }] } });
      if (url.includes("sign%20") || decodeURIComponent(url).includes("/sign ")) return reply(200, { status: true, response: "0x5160" });
      if (url.endsWith("/api/quests/Q1") && (!init?.method || init.method === "GET")) return reply(200, { id: "Q1", version: 2 });
      if (lost) { lost = false; throw new TypeError("fetch failed"); } // saved by the marketplace, answer lost
      return reply(409, { error: "already_submitted", id: "SUB7" });
    });
    const body = '{"device_id":"lost-answer"}\n';
    const send = () => request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(body), "lost.ndjson");
    const first = await send();
    assert.equal(first.status, 503);
    assert.match(first.body.error, /try again/i);
    const retry = await send();
    assert.equal(retry.status, 201);
    assert.equal(retry.body.submissionId, "SUB7");
    const entry = retry.body.deliveryConfig["quest-SUB7"];
    assert.equal(fs.readFileSync(entry.path, "utf8"), body); // the file kept from the first attempt
    const indexFile = path.join(path.dirname(entry.path), "quest-deliveries.json");
    assert.equal(JSON.parse(fs.readFileSync(indexFile, "utf8"))["quest-SUB7"].file, path.basename(entry.path));
    fs.rmSync(entry.path, { force: true });
    fs.rmSync(indexFile, { force: true });
  });

  it("counts device ids that are also JavaScript object names, and refuses more than 1,000 devices before signing", async () => {
    nodeAndMarket();
    const odd = '{"device_id":"constructor"}\n{"device_id":"constructor"}\n{"device_id":"__proto__"}\n';
    const ok = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(odd), "odd.ndjson");
    assert.equal(ok.status, 201);
    assert.deepEqual(ok.body.counts, JSON.parse('{"constructor":2,"__proto__":1}')); // a literal __proto__ would set the prototype
    fs.rmSync(ok.body.deliveryConfig["quest-SUB1"].path, { force: true });
    fetchMock.mockClear();
    const many = Array.from({ length: 1001 }, (_, i) => `{"device_id":"d${i}"}`).join("\n");
    const refused = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(many), "many.ndjson");
    assert.equal(refused.status, 422);
    assert.equal(fetchMock.mock.calls.length, 0); // nothing signed, nothing asked
  });

  it("counts a CSV file by its device_id column", async () => {
    nodeAndMarket();
    const csv = "time,device_id,value\n1,dev-a,3\n2,dev-a,4\n3,dev-c,5\n";
    const response = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(`\uFEFF${csv}`), "readings.csv");
    assert.equal(response.status, 201);
    assert.deepEqual(response.body.counts, { "dev-a": 2, "dev-c": 1 }); // also with a byte-order mark before the header
    fs.rmSync(response.body.deliveryConfig["quest-SUB1"].path, { force: true });
  });

  it("refuses a file without device ids, and submits nothing when the node cannot sign", async () => {
    nodeAndMarket();
    const bad = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from('{"t":1}\n'), "x.ndjson");
    assert.equal(bad.status, 422);
    assert.equal(fetchMock.mock.calls.length, 0);
    nodeAndMarket({ status: false, error: "Signing failed" });
    const unsigned = await request(server).post("/api/marketplace/quests/Q1/slots/2/deliveries").field("sourceId", "SRC-V").attach("file", Buffer.from(NDJSON), "readings.ndjson");
    assert.equal(unsigned.status, 503);
    assert.equal(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/submissions")), false);
  });
});

describe("quest actions need an admin", () => {
  it("a viewer's quest actions are refused before anything is forwarded; reading is allowed", async () => {
    fetchMock.mockResolvedValue(reply(200, []));
    for (const path of ["/api/marketplace/quests/Q1/claims", "/api/marketplace/quests/Q1/slots/1/collection", "/api/marketplace/quests/Q1/slots/1/disputes", "/api/marketplace/quests/Q1/slots/1/deliveries"]) {
      assert.equal((await request(server).post(path).set("x-test-role", "viewer").send({ sourceId: "S1", reason: "because" })).status, 403, path);
    }
    assert.equal(fetchMock.mock.calls.length, 0);
    assert.equal((await request(server).get("/api/marketplace/quests/claims/mine").set("x-test-role", "viewer")).status, 200);
  });
});

// FR-17 live streams: the publisher's delivery service reads a source's new readings from here (delivery secret),
// in the order they were recorded, starting from "now" on its first call.
describe("stream feed for the delivery service", () => {
  it("lists a source's successful readings after a cursor, oldest first, with each reading's attested hash and proof", async () => {
    const { createDataSource } = await import("../../../src/features/data-sources/dataSources.repository.js");
    const { createDataSourceRead, linkDataSourceReadProof } = await import("../../../src/features/data-reads/dataReads.repository.js");
    const { createProofRecord } = await import("../../../src/features/integritas/integritas.repository.js");
    const source = createDataSource({ name: "Greenhouse", type: "webhook", config: {} }) as { id: string };
    const other = createDataSource({ name: "Other", type: "webhook", config: {} }) as { id: string };
    const read = (src: string, data: unknown, status: "success" | "failed" = "success") =>
      createDataSourceRead({ dataSourceId: src, sourceName: "x", sourceUrl: "x", triggerType: "webhook", status, hash: `h-${JSON.stringify(data)}`, preview: data }).id;
    const auth = { Authorization: `Bearer ${SECRET}` };
    const feed = (query: string) => request(server).get(`/api/marketplace/delivery/sources/${source.id}/reads${query}`).set(auth);

    read(source.id, { t: 0 }); // before the delivery service started: not delivered
    const start = await feed("");
    assert.equal(start.status, 200);
    assert.deepEqual(start.body.reads, []);
    const a = read(source.id, { t: 1 });
    read(source.id, { t: 2 }, "failed"); // a failed read is not a reading
    read(other.id, { t: 3 }); // another source's reading is not this stream's
    const b = read(source.id, { t: 4 });
    linkDataSourceReadProof(b, createProofRecord({ hash: "h-{\"t\":4}", proofUid: "uid-4", proofStatus: "complete" }).id);
    const next = await feed(`?after=${start.body.cursor}`);
    assert.deepEqual(next.body.reads.map((r: { id: string; data: unknown; hash: string; proof: string | null }) => [r.id, r.data, r.hash, r.proof]), [
      [a, { t: 1 }, 'h-{"t":1}', null],
      [b, { t: 4 }, 'h-{"t":4}', "integritas:uid:uid-4"],
    ]);
    assert.equal(next.body.cursor, b);
    assert.deepEqual((await feed(`?after=${b}`)).body.reads, []);
    assert.equal((await request(server).get(`/api/marketplace/delivery/sources/${source.id}/reads`)).status, 401); // the delivery secret is needed
  });
});

describe("stream feed review (2026-11-19)", () => {
  const auth = { Authorization: `Bearer ${SECRET}` };
  it("an unknown cursor (e.g. its read was deleted) starts from now, never replays the history", async () => {
    const { createDataSource } = await import("../../../src/features/data-sources/dataSources.repository.js");
    const { createDataSourceRead } = await import("../../../src/features/data-reads/dataReads.repository.js");
    const source = createDataSource({ name: "Quiet", type: "webhook", config: {} }) as { id: string };
    const old = createDataSourceRead({ dataSourceId: source.id, sourceName: "x", sourceUrl: "x", triggerType: "webhook", status: "success", hash: "h", preview: { t: 0 } }).id;
    const r = await request(server).get(`/api/marketplace/delivery/sources/${source.id}/reads?after=gone-read-id`).set(auth);
    assert.deepEqual(r.body, { reads: [], cursor: old });
  });

  it("output targets and cameras are not streams", async () => {
    const { createDataSource } = await import("../../../src/features/data-sources/dataSources.repository.js");
    for (const type of ["mqtt-output", "pi-camera"]) {
      const source = createDataSource({ name: type, type, config: {} }) as { id: string };
      assert.equal((await request(server).get(`/api/marketplace/delivery/sources/${source.id}/reads`).set(auth)).status, 404, type);
    }
  });

  it("stream reads have their own rate limit, so polling never starves heartbeats", async () => {
    const { createDataSource } = await import("../../../src/features/data-sources/dataSources.repository.js");
    const source = createDataSource({ name: "Busy", type: "webhook", config: {} }) as { id: string };
    for (let i = 0; i < 61; i++) await request(server).get(`/api/marketplace/delivery/sources/${source.id}/reads`).set(auth).expect(200);
    fetchMock.mockResolvedValue(reply(204, {}));
    assert.notEqual((await request(server).post(`/api/marketplace/delivery/sources/${source.id}/heartbeat`).set(auth).send({})).status, 429);
  });
});

// ADR 0046 step 6, A20: a file listing's data file is the newest Integritas-stamped reading of its source, attached by
// Edge Studio itself and served by the publisher that ships with it, so a buyer can verify what they get.
describe("ADR 0046 A20 listing data files", () => {
  let sourceId: string;
  let listings: { id: string; type: string; sourceId: string; state: string }[];
  const sha3 = (text: string) => crypto.createHash("sha3-256").update(text).digest("hex") as string;
  const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  // A reading of the source and its proof: ready = confirmed on chain. at orders them (the newest wins).
  async function stamp(preview: unknown, at: string, status = "ready", hash = sha3(pretty(preview))) {
    const reads = await import("../../../src/features/data-reads/dataReads.repository.js");
    const proofs = await import("../../../src/features/integritas/integritas.repository.js");
    const { db } = await import("../../../src/db/database.js");
    const read = reads.createDataSourceRead({ dataSourceId: sourceId, sourceName: "Greenhouse", sourceUrl: "sensor://greenhouse", triggerType: "schedule", status: "success", hash, preview });
    const proof = proofs.createProofRecord({ hash, proofUid: `0xUID-${at}`, proofStatus: status });
    reads.linkDataSourceReadProof(read.id, proof.id);
    db.prepare("UPDATE integritas_proofs SET created_at = ? WHERE id = ?").run(at, proof.id);
    return proof;
  }
  const attach = (id: string) => request(server).post(`/api/marketplace/publisher/listings/${id}/file`);
  beforeEach(async () => {
    const { createDataSource } = await import("../../../src/features/data-sources/dataSources.repository.js");
    sourceId = (createDataSource({ name: "Greenhouse", type: "webhook", config: {} }) as { id: string }).id;
    listings = [
      { id: "L-FILE", type: "file", sourceId, state: "draft" },
      { id: "L-STREAM", type: "stream", sourceId, state: "published" },
    ];
    fetchMock.mockImplementation(async (url: string) => (url.includes("/api/publisher/listings") ? reply(200, listings) : reply(404)));
  });
  afterEach(async () => {
    const service = await import("../../../src/features/marketplace/marketplace.service.js");
    fs.rmSync(service.listingFilesFolder(), { recursive: true, force: true });
  });

  it("attaches the newest reading confirmed on chain, byte for byte as stamped, and replaces it on the next attach", async () => {
    await stamp({ t: 1 }, "2026-12-08T10:00:00.000Z");
    await stamp({ t: 2 }, "2026-12-08T11:00:00.000Z");
    await stamp({ t: 3 }, "2026-12-08T12:00:00.000Z", "pending"); // not on chain yet: never attached
    const first = await attach("L-FILE");
    assert.equal(first.status, 201);
    assert.deepEqual(
      { ...first.body, attachedAt: undefined },
      { listingId: "L-FILE", file: `L-FILE-${sha3(pretty({ t: 2 }))}.json`, fingerprint: sha3(pretty({ t: 2 })), size: pretty({ t: 2 }).length, readingAt: "2026-12-08T11:00:00.000Z", proofUid: "0xUID-2026-12-08T11:00:00.000Z", attachedAt: undefined },
    );
    const service = await import("../../../src/features/marketplace/marketplace.service.js");
    const stored = path.join(service.listingFilesFolder(), first.body.file);
    assert.equal(fs.readFileSync(stored, "utf8"), pretty({ t: 2 }));
    assert.equal((await request(server).get("/api/marketplace/publisher/listing-files")).body["L-FILE"].fingerprint, sha3(pretty({ t: 2 })));

    await stamp({ t: 4 }, "2026-12-08T13:00:00.000Z");
    const second = await attach("L-FILE");
    assert.equal(second.body.fingerprint, sha3(pretty({ t: 4 })));
    assert.equal(fs.existsSync(stored), false); // the replaced file is gone
  });

  it("skips a reading whose rebuilt bytes do not match its stamped hash", async () => {
    await stamp({ t: 1 }, "2026-12-08T10:00:00.000Z");
    await stamp({ t: 2 }, "2026-12-08T11:00:00.000Z", "ready", "f".repeat(64)); // the stored reading no longer matches
    assert.equal((await attach("L-FILE")).body.fingerprint, sha3(pretty({ t: 1 })));
  });

  it("refuses a source without a stamped reading, a stream listing, a listing of another installation and a non-admin", async () => {
    const none = await attach("L-FILE");
    assert.equal(none.status, 422);
    assert.equal(none.body.errorCode, "marketplace_no_stamped_reading");
    await stamp({ t: 1 }, "2026-12-08T10:00:00.000Z");
    assert.equal((await attach("L-STREAM")).status, 422);
    assert.equal((await attach("L-OTHER")).status, 404);
    assert.equal((await attach("L-FILE").set("x-test-role", "viewer")).status, 403);
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    assert.equal((await attach("L-FILE")).status, 503);
  });

  it("gives the publisher the file of a live file listing, at its path inside the publisher", async () => {
    const service = await import("../../../src/features/marketplace/marketplace.service.js");
    await stamp({ t: 3 }, "2026-12-08T10:00:00.000Z");
    const sent = (await attach("L-FILE").expect(201)).body;
    listings[0].state = "published";
    fetchMock.mockImplementation(async (url: string) => (url.includes("/api/publisher/listings") ? reply(200, listings) : reply(404)));
    service.resetPublisherCredentialForTests();
    const config = await service.getPublisherConfig();
    assert.deepEqual(config.files, { "L-FILE": { path: `/listing-files/${sent.file}`, fingerprint: sent.fingerprint } });
  });

  it("A20 publishing a file listing without a data file attaches the newest stamped reading first, and refuses only when there is none", async () => {
    const publish = (id: string) => request(server).post(`/api/marketplace/publisher/listings/${id}/transitions`).send({ to: "published", acceptDeclaration: 1 });
    const forwardedTransitions = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/transitions")).length;
    fetchMock.mockImplementation(async (url: string) => (url.endsWith("/transitions") ? reply(200, { id: "L-FILE" }) : url.includes("/api/publisher/listings") ? reply(200, listings) : reply(404)));

    const refused = await publish("L-FILE");
    assert.equal(refused.status, 422);
    assert.equal(refused.body.errorCode, "data_file_required");
    assert.match(refused.body.error, /no Integritas-stamped reading yet/);
    assert.equal(forwardedTransitions(), 0);

    await stamp({ t: 4 }, "2026-12-08T10:00:00.000Z");
    assert.equal((await publish("L-FILE")).status, 200);
    assert.equal((await request(server).get("/api/marketplace/publisher/listing-files")).body["L-FILE"].fingerprint, sha3(pretty({ t: 4 })));
    assert.equal((await publish("L-STREAM")).status, 200); // a stream has no data file
    assert.equal(forwardedTransitions(), 2);
    // Pausing or unpublishing a file listing needs no file.
    fs.rmSync((await import("../../../src/features/marketplace/marketplace.service.js")).listingFilesFolder(), { recursive: true, force: true });
    assert.equal((await request(server).post("/api/marketplace/publisher/listings/L-FILE/transitions").send({ to: "paused" })).status, 200);
  });

  it("LP-12c sends the kept data file's size and fingerprint with a publish, and nothing the browser sends as a file", async () => {
    const transitionBodies = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/transitions")).map(([, init]) => JSON.parse((init as RequestInit).body as string));
    fetchMock.mockImplementation(async (url: string) => (url.endsWith("/transitions") ? reply(200, { id: "L-FILE" }) : url.includes("/api/publisher/listings") ? reply(200, listings) : reply(404)));
    await stamp({ t: 6 }, "2026-12-08T10:00:00.000Z");
    const kept = (await attach("L-FILE").expect(201)).body;

    await request(server).post("/api/marketplace/publisher/listings/L-FILE/transitions").send({ to: "published", acceptDeclaration: 1, file: { sizeBytes: 999999, fingerprint: "0".repeat(64) } }).expect(200);
    await request(server).post("/api/marketplace/publisher/listings/L-STREAM/transitions").send({ to: "published", acceptDeclaration: 1 }).expect(200);
    await request(server).post("/api/marketplace/publisher/listings/L-FILE/transitions").send({ to: "paused" }).expect(200);

    assert.deepEqual(transitionBodies(), [
      { to: "published", acceptDeclaration: 1, file: { sizeBytes: kept.size, fingerprint: kept.fingerprint } },
      { to: "published", acceptDeclaration: 1 }, // a stream has no data file
      { to: "paused" },
    ]);
    assert.equal(kept.size, Buffer.byteLength(pretty({ t: 6 })));
  });

  it("A19 refuses a publish with 503 when the marketplace cannot say what the listing is", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const response = await request(server).post("/api/marketplace/publisher/listings/L-FILE/transitions").send({ to: "published" });
    assert.equal(response.status, 503);
  });

  it("A19 heartbeats list the file listings whose data file is kept here, and drop one whose file went missing", async () => {
    await stamp({ t: 5 }, "2026-12-08T10:00:00.000Z");
    const sent = (await attach("L-FILE").expect(201)).body;
    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    const beat = () => request(server).post(`/api/marketplace/delivery/sources/${sourceId}/heartbeat`).set("Authorization", `Bearer ${SECRET}`).send({});
    await beat().expect(200);
    assert.deepEqual(lastCall().body, { files: ["L-FILE"] });

    const service = await import("../../../src/features/marketplace/marketplace.service.js");
    fs.rmSync(path.join(service.listingFilesFolder(), sent.file));
    await beat().expect(200);
    assert.deepEqual(lastCall().body, { files: [] });
  });
});

// A15: the payout wallet is set from Edge Studio, signed by this node's managed key, which the marketplace pins at the
// first binding; only that key can change it later.
describe("A15 payout wallet", () => {
  const NODE_HEX = `0x${"fe".repeat(32)}`;
  const CHOSEN = `0x${"ab".repeat(32)}`;
  let nodeAddress: string;
  let wallet: { address: string | null };
  const CHALLENGE = "edge-marketplace-wallet-binding:PA:secret-1";
  let put: { status: number; body: unknown };
  let challenge: unknown;
  let credential: { status: number; body: unknown };
  let sharedDataDir: string;
  beforeAll(async () => {
    nodeAddress = (await import("../../../src/shared/minima-address.js")).miniMinimaAddress(NODE_HEX)!;
    sharedDataDir = env.dataDir;
    env.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "payout-wallet-test-")); // the kept relay credential stays here
  });
  afterAll(async () => {
    (await import("../../../src/features/marketplace/marketplace.service.js")).resetPublisherCredentialForTests();
    fs.rmSync(env.dataDir, { recursive: true, force: true });
    env.dataDir = sharedDataDir;
  });
  beforeEach(async () => {
    (await import("../../../src/features/marketplace/marketplace.service.js")).resetPublisherCredentialForTests();
    wallet = { address: null };
    put = { status: 200, body: {} };
    challenge = CHALLENGE;
    // The relay credential names this installation's seller (PA), which the wallet challenge must carry.
    credential = { status: 201, body: { relayUrl: "https://relay.example", publisherId: "PA", secret: "relay-secret" } };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const plain = decodeURIComponent(url);
      if (url.endsWith("/api/integration/relay-credential")) return reply(credential.status, credential.body);
      if (url.endsWith("/keys")) return reply(200, { status: true, response: { keys: [{ publickey: "0xAABB" }] } });
      if (url.endsWith("/getaddress")) return reply(200, { status: true, response: { address: NODE_HEX, miniaddress: nodeAddress } });
      if (plain.includes("/sign ")) return reply(200, { status: true, response: "0x5160" });
      if (url.endsWith("/api/publisher/payout-wallet/challenge")) return reply(201, { challenge });
      if (url.endsWith("/api/publisher/payout-wallet") && init?.method === "PUT") return reply(put.status, put.body);
      if (url.endsWith("/api/publisher/payout-wallet")) return reply(200, { ...wallet, changedAt: null, payableFrom: null });
      if (url.endsWith("/transitions")) return reply(200, { id: "L-STREAM" });
      if (url.includes("/api/publisher/listings")) return reply(200, [{ id: "L-STREAM", type: "stream", sourceId: "SRC-1", state: "draft" }]);
      return reply(404, {});
    });
  });
  const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: decodeURIComponent(String(url)), method: (init as RequestInit | undefined)?.method ?? "GET", body: (init as RequestInit | undefined)?.body }));
  const puts = () => calls().filter((c) => c.url.endsWith("/api/publisher/payout-wallet") && c.method === "PUT");

  it("reads the payout wallet for any signed-in role", async () => {
    wallet = { address: CHOSEN };
    const response = await request(server).get("/api/marketplace/payout-wallet").set("x-test-role", "viewer");
    assert.equal(response.status, 200);
    assert.equal(response.body.address, CHOSEN);
  });

  it("sets the node's own address, or a chosen one, signing the marketplace's challenge with the node key", async () => {
    assert.equal((await request(server).put("/api/marketplace/payout-wallet").send({})).status, 200);
    const signCall = calls().find((c) => c.url.includes("/sign "))!;
    assert.ok(signCall.url.endsWith(`sign publickey:0xAABB data:0x${Buffer.from(CHALLENGE, "utf8").toString("hex").toUpperCase()}`));
    assert.deepEqual(JSON.parse(String(puts().at(-1)!.body)), { address: nodeAddress, publicKey: "0xAABB", signature: "0x5160" });

    assert.equal((await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN })).status, 200);
    assert.equal(JSON.parse(String(puts().at(-1)!.body)).address, CHOSEN);
  });

  it("refuses a bad address, a non-admin and a node that cannot sign before anything is sent, and passes the marketplace's refusal on", async () => {
    assert.equal((await request(server).put("/api/marketplace/payout-wallet").send({ address: "not-an-address" })).status, 400);
    assert.equal((await request(server).put("/api/marketplace/payout-wallet").set("x-test-role", "viewer").send({})).status, 403);
    fetchMock.mockImplementationOnce(async () => reply(200, { status: true, response: { keys: [] } }));
    assert.equal((await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN })).status, 503);
    assert.equal(puts().length, 0);

    put = { status: 403, body: { error: "wallet_signer_mismatch", message: "Only the Edge Studio node that set the payout wallet can change it." } };
    const refused = await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.errorCode, "marketplace_wallet_signer_mismatch");
  });

  it.each([
    ["another prefix", "edge-marketplace-loyalty-link:PA:inst-1:secret-1"],
    ["another seller's id", "edge-marketplace-wallet-binding:PB:secret-1"],
    ["a seller id that only starts with this one", "edge-marketplace-wallet-binding:PAX:secret-1"],
    ["the prefix and nothing after it", "edge-marketplace-wallet-binding:PA:"],
    ["an empty text", ""],
  ])("refuses a challenge with %s with 502 and never asks the node to sign it", async (_case, text) => {
    challenge = text;
    const response = await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN });
    assert.equal(response.status, 502);
    assert.equal(response.body.errorCode, "marketplace_unexpected_challenge");
    assert.ok(!calls().some((c) => c.url.includes("/sign ")));
    assert.equal(puts().length, 0);
  });

  it("refuses a challenge that is not text and never asks the node to sign it", async () => {
    challenge = 42;
    const response = await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN });
    assert.ok(response.status >= 400);
    assert.ok(!calls().some((c) => c.url.includes("/sign ")));
    assert.equal(puts().length, 0);
  });

  it("signs the expected challenge on a marketplace without a relay, asking for the seller id once", async () => {
    credential = { status: 201, body: { relayUrl: null, publisherId: "PA", secret: "relay-secret" } };
    assert.equal((await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN })).status, 200);
    assert.equal((await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN })).status, 200);
    assert.equal(calls().filter((c) => c.url.includes("/sign ")).length, 2);
    assert.equal(puts().length, 2);
    assert.equal(calls().filter((c) => c.url.endsWith("/relay-credential")).length, 1);
  });

  it("refuses with 503 and never asks the node to sign when this installation does not know its seller id", async () => {
    credential = { status: 404, body: { error: "not_found" } };
    const response = await request(server).put("/api/marketplace/payout-wallet").send({ address: CHOSEN });
    assert.equal(response.status, 503);
    assert.equal(response.body.errorCode, "marketplace_seller_unknown");
    assert.ok(!calls().some((c) => c.url.includes("/sign ")));
    assert.equal(puts().length, 0);
  });

  it("after a publish, sets the node's own address when no payout wallet is set, and leaves a set one alone", async () => {
    const publish = () => request(server).post("/api/marketplace/publisher/listings/L-STREAM/transitions").send({ to: "published", acceptDeclaration: 1 });
    assert.equal((await publish()).status, 200);
    await vi.waitFor(() => assert.equal(puts().length, 1));
    assert.equal(JSON.parse(String(puts()[0].body)).address, nodeAddress);

    wallet = { address: CHOSEN };
    assert.equal((await publish()).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(puts().length, 1);
  });
});

describe("loyalty seller link", () => {
  it("needs an admin", async () => {
    assert.equal((await request(server).post("/api/marketplace/loyalty-link").set("x-test-role", "viewer")).status, 403);
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("answers 503 while the marketplace is not configured", async () => {
    env.marketplaceInstallationKey = "";
    const res = await request(server).post("/api/marketplace/loyalty-link");
    assert.equal(res.status, 503);
    assert.equal(res.body.errorCode, "marketplace_not_configured");
  });

  it("answers 409 without calling anything while this installation is not linked to Integritas", async () => {
    const res = await request(server).post("/api/marketplace/loyalty-link");
    assert.equal(res.status, 409);
    assert.equal(res.body.errorCode, "integritas_not_connected");
    assert.equal(fetchMock.mock.calls.length, 0);
  });
});
