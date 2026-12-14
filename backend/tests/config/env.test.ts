import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";

/** env is read once at module load, so each case needs a fresh module registry. */
async function loadEnv(overrides: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
  return (await import("../../src/config/env.js")).env;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Integritas timeout configuration", () => {
  it("defaults to five minutes per request attempt", async () => {
    vi.stubEnv("INTEGRITAS_REQUEST_TIMEOUT_MS", undefined);
    const env = await loadEnv({});
    assert.equal(env.integritasRequestTimeoutMs, 300000);
  });

  it("honours an explicit operator timeout", async () => {
    const env = await loadEnv({ INTEGRITAS_REQUEST_TIMEOUT_MS: "60000" });
    assert.equal(env.integritasRequestTimeoutMs, 60000);
  });
});

describe("resource limit configuration", () => {
  it("uses the documented defaults when nothing is set", async () => {
    const env = await loadEnv({});

    assert.equal(env.egressMaxResponseBytes, 5 * 1024 * 1024);
    assert.equal(env.egressTimeoutMs, 5000);
    assert.equal(env.egressMaxConcurrent, 4);
    assert.equal(env.egressQueueLimit, 32);
    assert.equal(env.uploadMaxFileBytes, 100 * 1024 * 1024);
    assert.equal(env.uploadMaxFiles, 1);
    assert.equal(env.uploadMaxFields, 8);
    assert.equal(env.mqttMaxPayloadBytes, 256 * 1024);
  });

  it("honours an operator value inside the supported range", async () => {
    const env = await loadEnv({ EGRESS_MAX_RESPONSE_BYTES: String(20 * 1024 * 1024), EGRESS_MAX_CONCURRENT: "8" });

    assert.equal(env.egressMaxResponseBytes, 20 * 1024 * 1024);
    assert.equal(env.egressMaxConcurrent, 8);
  });

  it("clamps a value above the hard maximum rather than honouring it", async () => {
    const env = await loadEnv({
      EGRESS_MAX_RESPONSE_BYTES: String(500 * 1024 * 1024),
      EGRESS_TIMEOUT_MS: "600000",
      EGRESS_MAX_CONCURRENT: "512",
      EGRESS_QUEUE_LIMIT: "100000",
      MQTT_MAX_PAYLOAD_BYTES: String(64 * 1024 * 1024)
    });

    assert.equal(env.egressMaxResponseBytes, 50 * 1024 * 1024);
    assert.equal(env.egressTimeoutMs, 60000);
    assert.equal(env.egressMaxConcurrent, 16);
    assert.equal(env.egressQueueLimit, 256);
    assert.equal(env.mqttMaxPayloadBytes, 4 * 1024 * 1024);
  });

  it("clamps a value below the floor, so a limit cannot be set to zero or negative", async () => {
    const env = await loadEnv({ EGRESS_MAX_CONCURRENT: "0", EGRESS_QUEUE_LIMIT: "-5", EGRESS_TIMEOUT_MS: "1" });

    assert.equal(env.egressMaxConcurrent, 1);
    assert.equal(env.egressQueueLimit, 1);
    assert.equal(env.egressTimeoutMs, 100);
  });

  it("falls back to the default when the value is not a number", async () => {
    const env = await loadEnv({ EGRESS_MAX_CONCURRENT: "unlimited" });
    assert.equal(env.egressMaxConcurrent, 4);
  });

  it("lets the upload size cap be raised without a ceiling, since stamping large files is the product", async () => {
    const env = await loadEnv({ UPLOAD_MAX_FILE_BYTES: String(4 * 1024 * 1024 * 1024) });
    assert.equal(env.uploadMaxFileBytes, 4 * 1024 * 1024 * 1024);
  });
});

describe("platform", () => {
  it("is the Pi unless the desktop app says otherwise", async () => {
    vi.stubEnv("EDGE_STUDIO_PLATFORM", undefined);
    assert.equal((await loadEnv({})).platform, "pi");
    assert.equal((await loadEnv({ EDGE_STUDIO_PLATFORM: "windows" })).platform, "pi");
    assert.equal((await loadEnv({ EDGE_STUDIO_PLATFORM: "desktop" })).platform, "desktop");
  });
});

describe("Minima backups folder", () => {
  it("is the Pi's shared mount unless set, and resolves a configured folder", async () => {
    vi.stubEnv("MINIMA_BACKUPS_DIR", undefined);
    assert.equal((await loadEnv({})).minimaBackupsDir, "/minima-backups");
    assert.equal((await loadEnv({ MINIMA_BACKUPS_DIR: "/srv/minima/backups" })).minimaBackupsDir, "/srv/minima/backups");
  });
});

describe("desktop serving configuration", () => {
  it("listens on every interface and serves no frontend by default", async () => {
    vi.stubEnv("LISTEN_HOST", undefined);
    vi.stubEnv("FRONTEND_DIST_DIR", undefined);
    const env = await loadEnv({});

    assert.equal(env.listenHost, "0.0.0.0");
    assert.equal(env.frontendDistDir, "");
  });

  it("honours an explicit listen host and an absolute frontend folder", async () => {
    const env = await loadEnv({ LISTEN_HOST: "127.0.0.1", FRONTEND_DIST_DIR: "/opt/edge-studio/frontend" });

    assert.equal(env.listenHost, "127.0.0.1");
    assert.equal(env.frontendDistDir, "/opt/edge-studio/frontend");
  });
});

describe("publisher listing files folder", () => {
  it("defaults to the publisher container's mount point", async () => {
    vi.stubEnv("PUBLISHER_LISTING_FILES_DIR", undefined);
    const env = await loadEnv({});
    assert.equal(env.publisherListingFilesDir, "/listing-files");
  });

  it("uses the configured folder when the publisher shares the backend's filesystem", async () => {
    const env = await loadEnv({ PUBLISHER_LISTING_FILES_DIR: "/srv/edge-studio/data/marketplace-files" });
    assert.equal(env.publisherListingFilesDir, "/srv/edge-studio/data/marketplace-files");
  });
});
