import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

// The marketplace address and installation key: set by the installation (environment) or connected in the app, where
// the key is stored encrypted. The environment wins, so a headless install behaves as before.
const KEY = "esk_installation-key-for-connection-tests";

let teardown: () => void;
let env: typeof import("../../../src/config/env.js").env;
let connection: typeof import("../../../src/features/marketplace/marketplaceConnection.service.js");
let settings: typeof import("../../../src/features/settings/settings.repository.js");

beforeAll(async () => {
  teardown = (await setupTestDatabase()).teardown;
  env = (await import("../../../src/config/env.js")).env;
  connection = await import("../../../src/features/marketplace/marketplaceConnection.service.js");
  settings = await import("../../../src/features/settings/settings.repository.js");
});

afterAll(() => teardown());

beforeEach(() => {
  env.marketplaceUrl = "";
  env.marketplaceInstallationKey = "";
  connection.clearMarketplaceConnection();
});

describe("marketplace connection", () => {
  it("is none until connected, then the app's, with the key stored encrypted", () => {
    assert.deepEqual(connection.getMarketplaceConnection(), { url: "", key: "", source: "none" });
    connection.saveMarketplaceConnection("https://market.example", KEY);
    assert.deepEqual(connection.getMarketplaceConnection(), { url: "https://market.example", key: KEY, source: "app" });
    const stored = settings.getSetting(connection.MARKETPLACE_KEY_SETTING);
    assert.ok(stored);
    assert.equal(stored.includes(KEY), false);
    connection.clearMarketplaceConnection();
    assert.deepEqual(connection.getMarketplaceConnection(), { url: "", key: "", source: "none" });
  });

  it("prefers the installation's environment over a connection made in the app", () => {
    connection.saveMarketplaceConnection("https://app.example", "esk_from-the-app");
    env.marketplaceUrl = "https://env.example";
    env.marketplaceInstallationKey = KEY;
    assert.deepEqual(connection.getMarketplaceConnection(), { url: "https://env.example", key: KEY, source: "env" });
  });

  it("treats a stored key that cannot be decrypted as not connected", () => {
    connection.saveMarketplaceConnection("https://market.example", KEY);
    settings.saveSetting(connection.MARKETPLACE_KEY_SETTING, '{"iv":"x","tag":"y","value":"z"}');
    assert.equal(connection.getMarketplaceConnection().source, "none");
  });

  it("allows https, and plain http only for a marketplace on this machine", () => {
    for (const url of ["https://market.example", "http://localhost:3000", "http://127.0.0.1:3000"]) assert.equal(connection.isAllowedMarketplaceUrl(url), true, url);
    for (const url of ["http://market.example", "ftp://market.example", "not a url", "", "https://user:pw@market.example"]) assert.equal(connection.isAllowedMarketplaceUrl(url), false, url);
  });
});
