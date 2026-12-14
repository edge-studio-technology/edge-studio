import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";

// ADR 0046: the marketplace publisher ships with Edge Studio. ADR 0049: the installer always enables it (it waits idle
// until Edge Studio is connected, in the app or by the environment), generates the delivery secret it shares with the backend, and gives it the marketplace CA (if any)
// in a folder of its own, so the publisher never needs Edge Studio's data folder.
const installScript = readFileSync(join(process.cwd(), "install.sh"), "utf8");
function readFunction(name: string): string {
  const match = installScript.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n(?=\\n|$)`, "m"));
  assert.ok(match, `install.sh is missing ${name}()`);
  return match[0];
}
const run = (script: string, env: Record<string, string>) =>
  spawnSync("bash", ["-c", `log() { :; }\nwarn() { :; }\nchown() { :; }\n${script}`], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } });

describe("install.sh marketplace publisher (ADR 0046)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "install-publisher-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const functions = () =>
    ["ensure_marketplace_delivery_secret", "resolved_data_dir", "prepare_marketplace_trust"].map(readFunction).join("\n");

  it("generates the delivery secret when none is set, also before the marketplace is connected", () => {
    const secret = (env: Record<string, string>) =>
      run(`${functions()}\nensure_marketplace_delivery_secret\necho "secret=$MARKETPLACE_DELIVERY_SECRET"`, env).stdout.trim();
    assert.match(secret({ MARKETPLACE_URL: "https://market.example", MARKETPLACE_INSTALLATION_KEY: "esk_x" }), /^secret=[0-9a-f]{64}$/);
    assert.equal(secret({ MARKETPLACE_URL: "https://market.example", MARKETPLACE_INSTALLATION_KEY: "esk_x", MARKETPLACE_DELIVERY_SECRET: "kept" }), "secret=kept");
    assert.match(secret({ MARKETPLACE_URL: "", MARKETPLACE_INSTALLATION_KEY: "" }), /^secret=[0-9a-f]{64}$/);
  });

  it("copies a configured CA from the data folder into the publisher's trust folder, and removes a stale one", () => {
    mkdirSync(join(dir, "data"), { recursive: true });
    writeFileSync(join(dir, "data", "marketplace-ca.crt"), "CA-PEM");
    const env = { APP_DIR: dir, DATA_DIR: "./data", MARKETPLACE_URL: "https://market.example", MARKETPLACE_INSTALLATION_KEY: "esk_x" };
    const trust = join(dir, "data", "marketplace-trust", "ca.crt");
    let result = run(`${functions()}\nprepare_marketplace_trust`, { ...env, MARKETPLACE_CA_CERT_PATH: "/data/marketplace-ca.crt" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(trust, "utf8"), "CA-PEM");
    result = run(`${functions()}\nprepare_marketplace_trust`, { ...env, MARKETPLACE_CA_CERT_PATH: "" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(trust), false);
    assert.equal(existsSync(join(dir, "data", "marketplace-trust")), true); // the folder stays for the mount
  });

  // Live finding 2026-12-04: Docker created the missing marketplace-files mount as root, so the backend (uid 1000)
  // could not store an uploaded data file (500). The installer creates every publisher folder before Compose starts.
  it("creates the folders the publisher mounts, so Docker never creates them as root", () => {
    const env = { APP_DIR: dir, DATA_DIR: "./data", MARKETPLACE_URL: "https://market.example", MARKETPLACE_INSTALLATION_KEY: "esk_x", MARKETPLACE_CA_CERT_PATH: "" };
    const result = run(`${functions()}\nchown() { echo "chown $*" >> "${dir}/chown.log"; }\nprepare_marketplace_trust`, env);
    assert.equal(result.status, 0, result.stderr);
    for (const folder of ["marketplace-files", "marketplace-deliveries", "marketplace-trust"]) {
      assert.equal(existsSync(join(dir, "data", folder)), true, folder);
      assert.match(readFileSync(join(dir, "chown.log"), "utf8"), new RegExp(`1000:1000 .*${folder}`), folder);
    }
  });

  it("always adds the marketplace profile, so the publisher is there to be connected in the app", () => {
    assert.match(installScript, /\n  compose_profiles\+=\(marketplace\)\n/);
    assert.doesNotMatch(installScript, /marketplace_publisher_enabled/);
  });
});
