import { env } from "../../config/env.js";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "../../shared/crypto.js";
import { deleteSetting, getSetting, saveSetting } from "../settings/settings.repository.js";

// The marketplace this installation is connected to (ADR 0049): set by the installation's environment, or connected
// in the app by an admin, with the installation key stored encrypted. The environment wins, so an install that sets
// the key keeps it and the app shows it read-only.

export const MARKETPLACE_URL_SETTING = "marketplace.url";
export const MARKETPLACE_KEY_SETTING = "marketplace.installationKey";

export type MarketplaceConnection = { url: string; key: string; source: "env" | "app" | "none" };

const NOT_CONNECTED: MarketplaceConnection = { url: "", key: "", source: "none" };
let reportedUndecryptable = false; // read on every status request and publisher poll: say it once

export function getMarketplaceConnection(): MarketplaceConnection {
  if (env.marketplaceInstallationKey) return { url: env.marketplaceUrl, key: env.marketplaceInstallationKey, source: "env" };
  const url = getSetting(MARKETPLACE_URL_SETTING);
  const stored = getSetting(MARKETPLACE_KEY_SETTING);
  if (!url || !stored) return NOT_CONNECTED;
  try {
    return { url, key: decryptSecret(JSON.parse(stored) as EncryptedSecret), source: "app" };
  } catch {
    if (!reportedUndecryptable) console.error("Marketplace: the stored installation key could not be decrypted; connect again");
    reportedUndecryptable = true;
    return NOT_CONNECTED;
  }
}

export function saveMarketplaceConnection(url: string, key: string) {
  reportedUndecryptable = false;
  saveSetting(MARKETPLACE_URL_SETTING, url);
  saveSetting(MARKETPLACE_KEY_SETTING, JSON.stringify(encryptSecret(key)));
}

export function clearMarketplaceConnection() {
  deleteSetting(MARKETPLACE_URL_SETTING);
  deleteSetting(MARKETPLACE_KEY_SETTING);
}

/** The key travels in a header, so plain HTTP is only for a marketplace on this machine (development). */
export function isAllowedMarketplaceUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
  } catch {
    return false;
  }
}
