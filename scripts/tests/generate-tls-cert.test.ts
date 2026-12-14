import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";

// Live finding 2026-12-04: the certificate named only the address the Pi had at install time, so the Pi's other
// interface (Ethernet vs Wi-Fi) failed TLS checks. It now names every LAN address and is renewed when one is missing.
describe("scripts/generate-tls-cert.sh", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tls-cert-"));
    mkdirSync(join(dir, "bin"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // A fake `ip` answering like `ip -4 -o addr show scope global` on a Pi running Docker.
  const interfaces = (lines: string[]) => {
    writeFileSync(join(dir, "bin", "ip"), `#!/bin/sh\ncat <<'EOF'\n${lines.join("\n")}\nEOF\n`);
    chmodSync(join(dir, "bin", "ip"), 0o755);
  };
  const generate = (env: Record<string, string> = {}) =>
    spawnSync("bash", [join(process.cwd(), "scripts", "generate-tls-cert.sh")], {
      encoding: "utf8",
      env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, DATA_DIR: join(dir, "data"), ...env },
    });
  const certificate = () => readFileSync(join(dir, "data", "certs", "server.crt"), "utf8");
  const names = () =>
    spawnSync("openssl", ["x509", "-noout", "-ext", "subjectAltName", "-in", join(dir, "data", "certs", "server.crt")], { encoding: "utf8" }).stdout;

  const PI = [
    "2: eth0    inet 192.168.1.180/24 brd 192.168.1.255 scope global eth0",
    "3: wlan0    inet 192.168.1.76/24 brd 192.168.1.255 scope global dynamic wlan0",
    "4: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0",
    "5: br-176ba272c72c    inet 172.30.0.1/24 brd 172.30.0.255 scope global br-176ba272c72c",
  ];

  it("names every LAN address of the device, and none of Docker's bridges", () => {
    interfaces(PI);
    const result = generate();
    assert.equal(result.status, 0, result.stderr);
    assert.match(names(), /IP Address:192\.168\.1\.180\b/);
    assert.match(names(), /IP Address:192\.168\.1\.76\b/);
    assert.match(names(), /IP Address:127\.0\.0\.1\b/);
    assert.doesNotMatch(names(), /172\.(17|30)\./);
  });

  it("keeps a certificate that already names every address", () => {
    interfaces(PI);
    generate();
    const first = certificate();
    const result = generate();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(certificate(), first);
  });

  it("renews the certificate when the device has an address it does not name", () => {
    interfaces([PI[1]]);
    generate();
    const first = certificate();
    interfaces(PI);
    const result = generate();
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(certificate(), first);
    assert.match(names(), /IP Address:192\.168\.1\.180\b/);
  });
});
