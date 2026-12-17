import { env } from "../../config/env.js";
import { recordAuditEvent } from "../auth/audit.service.js";
import { readHostHardwareId } from "../host-capabilities/hostCapabilities.service.js";
import { deleteSetting, getSetting, saveSetting } from "../settings/settings.repository.js";

// FR-148, opt-in: only this flag is stored; the address itself stays in memory. See docs/adr/0051-opt-in-hardware-identifier-on-loyalty-check-ins.md.
const CONSENT_KEY = "loyalty.hardwareIdConsent";
const NORMALISED_MAC = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/;

/** The host agent's definite answer for this process: an address, or null for "none". Undefined until it answers. */
let cached: string | null | undefined;

const isSupported = () => env.platform === "pi" && Boolean(env.hostAgentUrl && env.hostAgentToken);

export function getHardwareIdConsent(): { enabled: boolean; supported: boolean } {
  return { enabled: getSetting(CONSENT_KEY) === "true", supported: isSupported() };
}

export function setHardwareIdConsent(enabled: boolean, userId: string | null) {
  if (enabled) saveSetting(CONSENT_KEY, "true");
  else deleteSetting(CONSENT_KEY);
  cached = undefined;
  recordAuditEvent(`loyalty.hardware_id_consent.${enabled ? "enabled" : "disabled"}`, { userId });
}

/** The MAC address to send with a check-in, or undefined when there is no consent, no host agent, or no usable address. */
export async function readLoyaltyHardwareId(): Promise<string | undefined> {
  if (!getHardwareIdConsent().enabled || !isSupported()) return undefined;
  if (cached === undefined) {
    try {
      const answer = await readHostHardwareId();
      if (answer === "none") cached = null;
      else if (typeof answer === "string" && NORMALISED_MAC.test(answer)) cached = answer;
    } catch {
      // An older host agent (404) or one that is down: send nothing now and ask again at the next check-in.
    }
  }
  return cached ?? undefined;
}
