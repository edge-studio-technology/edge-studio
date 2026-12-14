import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const secretsMock = vi.hoisted(() => ({ getIntegritasApiKey: vi.fn() }));
vi.mock("../../../src/features/settings/secrets.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/settings/secrets.service.js")>()),
  getIntegritasApiKey: secretsMock.getIntegritasApiKey
}));

const integritasServiceMock = vi.hoisted(() => ({ requestProofUid: vi.fn() }));
vi.mock("../../../src/features/integritas/integritas.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/features/integritas/integritas.service.js")>();
  return { ...actual, requestProofUid: (...args: Parameters<typeof actual.requestProofUid>) => integritasServiceMock.requestProofUid(...args) ?? actual.requestProofUid(...args) };
});

// The router is mounted without the global auth gate, so requireRole must not 401 the request.
vi.mock("../../../src/features/auth/auth.middleware.js", () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next()
}));

const uploadDir = path.join(os.tmpdir(), "edge-studio-uploads");

async function uploadDirEntries() {
  return fs.readdir(uploadDir).catch(() => [] as string[]);
}

/** Cleanup runs in the route's `finally`, after the response is flushed, so poll rather than race it. */
async function waitForUploadDir(expected: string[]) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const entries = await uploadDirEntries();
    if (entries.length === expected.length) return entries;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return uploadDirEntries();
}

let teardown: () => void;
let app: express.Express;

beforeAll(async () => {
  const testDb = await setupTestDatabase();
  teardown = testDb.teardown;
  const { integritasRouter } = await import("../../../src/features/integritas/integritas.routes.js");
  const { uploadErrorHandler } = await import("../../../src/middleware/uploadErrors.js");

  app = express();
  app.use("/api/integritas", integritasRouter);
  app.use(uploadErrorHandler);
});

afterAll(() => {
  teardown();
});

beforeEach(async () => {
  secretsMock.getIntegritasApiKey.mockReset();
  const { fileOperationRateLimiter } = await import("../../../src/features/auth/rate-limit.middleware.js");
  await fileOperationRateLimiter.resetKey("::ffff:127.0.0.1");
});

describe("upload temp file cleanup", () => {
  // multer writes the upload to /tmp before the handler runs, so every early return has to
  // remove it — not just the success path.
  for (const route of ["/api/integritas/stamp-file", "/api/integritas/verify-proof-file"]) {
    it(`removes the temp file when ${route} rejects an unlinked Integritas account`, async () => {
      secretsMock.getIntegritasApiKey.mockReturnValue("");
      const before = await uploadDirEntries();

      const response = await request(app).post(route).attach("file", Buffer.from("hello"), "proof.json");

      assert.equal(response.status, 400);
      assert.match(response.body.error as string, /not linked/);
      assert.deepEqual(await waitForUploadDir(before), before);
    });
  }

  it("still reports a missing file when no file is attached", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("api-key");

    const response = await request(app).post("/api/integritas/stamp-file").field("other", "value");

    assert.equal(response.status, 400);
    assert.match(response.body.error as string, /file is required/);
  });
});

describe("upload limits", () => {
  it("rejects a file past the size cap with 413 and leaves no temp file", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("api-key");
    const { env } = await import("../../../src/config/env.js");
    const before = await uploadDirEntries();

    const response = await request(app)
      .post("/api/integritas/stamp-file")
      .attach("file", Buffer.alloc(env.uploadMaxFileBytes + 1024), "big.bin");

    assert.equal(response.status, 413);
    assert.match(response.body.error as string, /byte limit/);
    assert.equal((response.body.errorDetails as { context?: { code?: string } }).context?.code, "LIMIT_FILE_SIZE");
    assert.deepEqual(await waitForUploadDir(before), before);
  });

  it("rejects more files than the count limit with 400", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("api-key");

    const response = await request(app)
      .post("/api/integritas/stamp-file")
      .attach("file", Buffer.from("one"), "a.bin")
      .attach("file", Buffer.from("two"), "b.bin");

    assert.equal(response.status, 400);
    assert.match(response.body.error as string, /Upload rejected/);
  });
});

describe("stamp creation rate limit", () => {
  beforeEach(async () => {
    const { integritasStampRateLimiter } = await import("../../../src/features/auth/rate-limit.middleware.js");
    await integritasStampRateLimiter.resetKey("::ffff:127.0.0.1");
  });

  it("allows 10 stamp requests per minute on /stamp-file, then returns 429 with rate-limit headers", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("");
    for (let index = 0; index < 10; index += 1) {
      const response = await request(app).post("/api/integritas/stamp-file").field("other", "value");
      assert.equal(response.status, 400);
      assert.equal(response.headers["ratelimit-limit"], "10");
    }

    const limited = await request(app).post("/api/integritas/stamp-file").field("other", "value");
    assert.equal(limited.status, 429);
    assert.equal(limited.headers["ratelimit-remaining"], "0");
    assert.ok(limited.headers["ratelimit-reset"]);
    assert.equal(limited.body.errorDetails.type, "rate_limited");
  });

  it("does not throttle proof history reads", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("");
    for (let index = 0; index < 11; index += 1) await request(app).post("/api/integritas/stamp-file").field("other", "value");

    const response = await request(app).get("/api/integritas/history");
    assert.equal(response.status, 200);
    assert.equal(response.headers["ratelimit-limit"], undefined);
  });
});

describe("file operation rate limit", () => {
  it("shares a 30-request limit across expensive proof routes and leaves history reads available", async () => {
    for (let index = 0; index < 30; index += 1) {
      const response = await request(app).get("/api/integritas/history/missing/download-zip");
      assert.equal(response.status, 404);
    }

    for (const [method, route] of [
      ["post", "/api/integritas/history/export-selected"],
      ["get", "/api/integritas/history/missing/download-zip"],
      ["post", "/api/integritas/history/missing/verify"],
      ["get", "/api/integritas/history/missing/verification-report"],
      ["post", "/api/integritas/verify-proof-file"],
    ] as const) {
      const response = await request(app)[method](route);
      assert.equal(response.status, 429, route);
      assert.equal(response.headers["ratelimit-remaining"], "0");
      assert.ok(response.headers["retry-after"]);
    }
    assert.equal((await request(app).get("/api/integritas/history")).status, 200);
  });
});

describe("upload failures", () => {
  beforeEach(async () => {
    const { integritasStampRateLimiter } = await import("../../../src/features/auth/rate-limit.middleware.js");
    await integritasStampRateLimiter.resetKey("::ffff:127.0.0.1");
  });

  it("answers 500 instead of hanging when stamping throws, and removes the upload", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("api-key");
    integritasServiceMock.requestProofUid.mockRejectedValueOnce(new Error("socket hang up"));
    const before = await uploadDirEntries();

    const response = await request(app).post("/api/integritas/stamp-file").attach("file", Buffer.from("data"), "data.bin").timeout(5000);

    assert.equal(response.status, 500);
    assert.match(response.body.error as string, /could not be stamped/);
    assert.deepEqual(await waitForUploadDir(before), before);
  });

  it("answers 400 for a proof file that is not JSON, and removes the upload", async () => {
    secretsMock.getIntegritasApiKey.mockReturnValue("api-key");
    const before = await uploadDirEntries();

    const response = await request(app).post("/api/integritas/verify-proof-file").attach("file", Buffer.from("not json"), "proof.json").timeout(5000);

    assert.equal(response.status, 400);
    assert.match(response.body.error as string, /not valid JSON/);
    assert.deepEqual(await waitForUploadDir(before), before);
  });
});
