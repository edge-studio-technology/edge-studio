import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { formatBytes, withoutTrailingSlashes } from "../../src/shared/format.js";

describe("formatBytes", () => {
  it("returns null for undefined input", () => {
    assert.equal(formatBytes(undefined), null);
  });

  it("formats bytes below 1 KB", () => {
    assert.equal(formatBytes(512), "512 B");
  });

  it("formats kilobytes", () => {
    assert.equal(formatBytes(1024), "1.0 KB");
    assert.equal(formatBytes(1536), "1.5 KB");
  });

  it("formats megabytes", () => {
    assert.equal(formatBytes(1024 * 1024), "1.0 MB");
  });

  it("formats gigabytes", () => {
    assert.equal(formatBytes(1024 * 1024 * 1024), "1.0 GB");
    assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), "2.5 GB");
  });

  it("formats zero as bytes", () => {
    assert.equal(formatBytes(0), "0 B");
  });
});

describe("withoutTrailingSlashes", () => {
  it("removes every trailing slash and keeps the rest", () => {
    assert.equal(withoutTrailingSlashes("https://market.example/"), "https://market.example");
    assert.equal(withoutTrailingSlashes("https://market.example/api///"), "https://market.example/api");
    assert.equal(withoutTrailingSlashes("https://market.example"), "https://market.example");
    assert.equal(withoutTrailingSlashes("///"), "");
    assert.equal(withoutTrailingSlashes(""), "");
  });

  it("stays fast on a long run of slashes that is not at the end", () => {
    const input = `https://${"/".repeat(200_000)}x`;
    const started = performance.now();
    assert.equal(withoutTrailingSlashes(input), input);
    assert.ok(performance.now() - started < 200);
  });
});
