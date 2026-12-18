import { bindLoyaltyReferralCode, IntegritasConnectError } from "../integritas-auth/integritas-auth-client.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";

// Integritas refuses a code with one of these reasons; each is shown with its own text (LP-11, FR-155).
const REFUSALS = ["invalid", "not_found", "own_code", "already_set", "too_late", "circular", "code_full"];

type LoyaltyReferralRefusal = { refused: { status: 400 | 404 | 409 | 503; errorCode: string; message: string } };
export type LoyaltyReferralResult = { applied: true } | LoyaltyReferralRefusal;

const NOT_CONNECTED: LoyaltyReferralRefusal = { refused: { status: 409, errorCode: "integritas_not_connected", message: "Connect this installation to Integritas first." } };
const NOT_ENABLED: LoyaltyReferralRefusal = { refused: { status: 404, errorCode: "loyalty_not_enabled", message: "Loyalty Points are not switched on yet." } };
const UNAVAILABLE: LoyaltyReferralRefusal = { refused: { status: 503, errorCode: "integritas_unavailable", message: "The code was not confirmed. Try again." } };

/** Binds the invite code of the person who invited this owner, with this device's token. Integritas checks every rule. */
export async function bindLoyaltyReferral(code: string): Promise<LoyaltyReferralResult> {
  for (const forceRefresh of [false, true]) {
    let access: Awaited<ReturnType<typeof getValidAccessToken>>;
    try {
      access = await getValidAccessToken(forceRefresh ? { forceRefresh } : undefined);
    } catch {
      return UNAVAILABLE;
    }
    if (!access.ok) return NOT_CONNECTED;
    try {
      return await bindLoyaltyReferralCode(access.accessToken, code);
    } catch (error) {
      if (!(error instanceof IntegritasConnectError)) return UNAVAILABLE;
      if (error.code && REFUSALS.includes(error.code)) {
        return { refused: { status: error.code === "invalid" ? 400 : 409, errorCode: `referral_${error.code}`, message: error.message } };
      }
      if (error.status === 401 && !forceRefresh) continue;
      if (error.status === 401) return NOT_CONNECTED;
      if ([403, 404, 501].includes(error.status)) return NOT_ENABLED;
      return UNAVAILABLE;
    }
  }
  return NOT_CONNECTED;
}
