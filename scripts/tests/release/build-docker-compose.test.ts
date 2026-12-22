import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";

const scriptPath = join(process.cwd(), "scripts/release/build-docker-compose.mjs");

describe("build-docker-compose.mjs", () => {
  let dir: string;
  let manifestPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "build-docker-compose-"));
    manifestPath = join(dir, "manifest.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        frontend: "ghcr.io/example/frontend@sha256:frontend",
        backend: "ghcr.io/example/backend@sha256:backend",
        updateAgent: "ghcr.io/example/update-agent@sha256:update-agent"
      })
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes network protection settings, update-agent host-agent wiring, and the public manifest URL", () => {
    const result = spawnSync(process.execPath, [scriptPath, manifestPath, "development", dir], { encoding: "utf8" });

    assert.equal(result.status, 0);
    const compose = readFileSync(join(dir, "docker-compose.yml"), "utf8");
    const envExample = readFileSync(join(dir, ".env.example"), "utf8");
    assert.match(
      compose,
      /EDGE_STUDIO_DOCKER_SUBNET: \$\{EDGE_STUDIO_DOCKER_SUBNET:-172\.30\.0\.0\/24\}/,
    );
    assert.match(
      compose,
      /EDGE_STUDIO_DOCKER_GATEWAY: \$\{EDGE_STUDIO_DOCKER_GATEWAY:-172\.30\.0\.1\}/,
    );
    assert.match(
      compose,
      /ipam:\n      config:\n        - subnet: \$\{EDGE_STUDIO_DOCKER_SUBNET:-172\.30\.0\.0\/24\}\n          gateway: \$\{EDGE_STUDIO_DOCKER_GATEWAY:-172\.30\.0\.1\}/,
    );
    assert.match(compose, /HOST_AGENT_URL: \$\{HOST_AGENT_URL:-http:\/\/host\.docker\.internal:38182\}/);
    assert.match(compose, /HOST_AGENT_TOKEN: \$\{HOST_AGENT_TOKEN:-\}/);
    assert.match(compose, /MARKETPLACE_INSTALLATION_KEY: \$\{MARKETPLACE_INSTALLATION_KEY:-\}/);
    assert.match(compose, /NODE_EXTRA_CA_CERTS: \$\{MARKETPLACE_CA_CERT_PATH:-\}/);
    assert.match(envExample, /^MARKETPLACE_DELIVERY_SECRET=$/m);
    assert.match(envExample, /^MARKETPLACE_CA_CERT_PATH=$/m);
    assert.match(envExample, /MANIFEST_URL=https:\/\/edgestudio\.technology\/manifest\/development\/manifest\.json/);
    assert.match(envExample, /HOST_AGENT_URL=http:\/\/host\.docker\.internal:38182/);
    assert.match(envExample, /^EDGE_STUDIO_DOCKER_SUBNET=172\.30\.0\.0\/24$/m);
    assert.match(envExample, /^EDGE_STUDIO_DOCKER_GATEWAY=172\.30\.0\.1$/m);
    for (const capability of ["CAMERA", "GPIO", "SENSORS", "DISPLAYS"]) {
      assert.match(compose, new RegExp(`ENABLE_${capability}: "false"`));
    }
    assert.doesNotMatch(compose, /DISPLAY_HELPER_(?:URL|TOKEN)/);
    assert.match(compose, /APP_SECRET: \$\{APP_SECRET:-\}/);
    assert.match(envExample, /^APP_SECRET=$/m);
    assert.doesNotMatch(compose, /dev-change-me/);
    assert.doesNotMatch(envExample, /dev-change-me/);
  });

  it("applies bounded json-file log rotation to every long-running service", () => {
    const result = spawnSync(process.execPath, [scriptPath, manifestPath, "development", dir], { encoding: "utf8" });

    assert.equal(result.status, 0);
    const compose = readFileSync(join(dir, "docker-compose.yml"), "utf8");
    assert.match(compose, /x-logging: &default-logging\n  driver: json-file\n  options:\n    max-size: "10m"\n    max-file: "3"\n/);
    for (const service of ["backend", "frontend", "update-agent", "minima"]) {
      assert.match(serviceBlock(compose, service), /\n    logging: \*default-logging\n/, service);
    }
  });

  // ADR 0046: release installs get the same marketplace publisher as source installs.
  it("adds the marketplace publisher under its profile, pinned by digest, in the backend's network, as in the source", () => {
    const result = spawnSync(process.execPath, [scriptPath, manifestPath, "development", dir], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const service = (text: string) => text.replace(/\r\n/g, "\n").match(/^  publisher:\n[\s\S]*?(?=\n  [a-z-]+:\n|\n\S)/m)?.[0];
    const released = service(readFileSync(join(dir, "docker-compose.yml"), "utf8"));
    assert.ok(released, "the release compose has no publisher service");
    assert.match(released, /image: ghcr\.io\/edge-studio-technology\/edge-marketplace-publisher@sha256:[0-9a-f]{64}/);
    assert.match(released, /profiles:\n\s+- marketplace/);
    assert.match(released, /network_mode: service:backend/);
    assert.equal(released, service(readFileSync(join(process.cwd(), "docker-compose.yml"), "utf8")));
  });

  // minimaglobal/minima:dev is no longer used anywhere: the Docker Desktop package runs the same pinned minimacore,
  // configured the same way, as every installed Edge Studio.
  it("runs the same pinned minimacore node as the source docker-compose.yml, never minimaglobal/minima", () => {
    const result = spawnSync(process.execPath, [scriptPath, manifestPath, "development", dir], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const released = readFileSync(join(dir, "docker-compose.yml"), "utf8").replace(/\r\n/g, "\n");
    const minima = (text: string) => text.match(/^  minima:\n[\s\S]*?(?=\n  [a-z-]+:\n|\nnetworks:)/m)?.[0];
    assert.doesNotMatch(released, /minimaglobal\/minima[:@\s]/);
    assert.match(minima(released) ?? "", /image: minimaglobal\/minimacore@sha256:[0-9a-f]{64}/);
    assert.match(minima(released) ?? "", /^      minima_daemon: "true"$/m);
    assert.equal(minima(released), minima(readFileSync(join(process.cwd(), "docker-compose.yml"), "utf8").replace(/\r\n/g, "\n")));
  });

  it("publishes the Minima peer-to-peer port 9001 and never the MDS port 9003", () => {
    const result = spawnSync(process.execPath, [scriptPath, manifestPath, "development", dir], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const released = readFileSync(join(dir, "docker-compose.yml"), "utf8");
    assert.match(released, /- "\$\{MINIMA_P2P_PORT:-9001\}:9001"/);
    assert.doesNotMatch(released, /9003/);
    assert.match(readFileSync(join(dir, ".env.example"), "utf8"), /^MINIMA_P2P_PORT=9001$/m);
  });

  it("keeps the same log rotation policy as the source docker-compose.yml", () => {
    const source = readFileSync(join(process.cwd(), "docker-compose.yml"), "utf8");
    assert.match(source, /x-logging: &default-logging\n  driver: json-file\n  options:\n    max-size: "10m"\n    max-file: "3"\n/);
    for (const service of ["backend", "frontend", "minima", "mqtt", "update-agent"]) {
      assert.match(serviceBlock(source, service), /\n    logging: \*default-logging\n/, service);
    }
  });
});

function serviceBlock(compose: string, service: string) {
  const match = compose.match(new RegExp(`\\n  ${service}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|\\nnetworks:)`));
  assert.ok(match, `service ${service} not found`);
  return match[1];
}
