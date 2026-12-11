import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import request from "supertest";
import { setupTestDatabase } from "./helpers/testDatabase.js";

let teardown: () => void;
let app: import("express").Express;
let frontendDir: string;

beforeAll(async () => {
  frontendDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-studio-frontend-"));
  fs.mkdirSync(path.join(frontendDir, "assets"));
  fs.writeFileSync(path.join(frontendDir, "index.html"), "<!doctype html><title>Edge Studio</title>");
  fs.writeFileSync(path.join(frontendDir, "assets", "app.js"), "console.log('app');");
  vi.stubEnv("FRONTEND_DIST_DIR", frontendDir);
  vi.resetModules();

  const testDb = await setupTestDatabase();
  teardown = testDb.teardown;
  const { createApp } = await import("../src/app.js");
  app = createApp();
});

afterAll(() => {
  teardown();
  vi.unstubAllEnvs();
  fs.rmSync(frontendDir, { recursive: true, force: true });
});

describe("frontend served by the backend (FRONTEND_DIST_DIR)", () => {
  it("serves the app shell without a session", async () => {
    const response = await request(app).get("/");
    assert.equal(response.status, 200);
    assert.match(response.text, /<title>Edge Studio<\/title>/);
  });

  it("serves built assets", async () => {
    const response = await request(app).get("/assets/app.js");
    assert.equal(response.status, 200);
    assert.match(response.text, /console\.log/);
  });

  it("answers a client-side route with the app shell", async () => {
    const response = await request(app).get("/automation/workflows");
    assert.equal(response.status, 200);
    assert.match(response.text, /<title>Edge Studio<\/title>/);
  });

  it("keeps unknown API paths behind authentication", async () => {
    const response = await request(app).get("/api/does-not-exist");
    assert.equal(response.status, 401);
  });
});
