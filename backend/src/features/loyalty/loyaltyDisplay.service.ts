import { IntegritasConnectError, readLoyaltyResource } from "../integritas-auth/integritas-auth-client.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";

export type LoyaltyDisplayResource = "summary" | "earnings" | "history" | "referral" | "wallet";
export type LoyaltyDisplayQuery = { range?: "7d" | "30d" | "90d" | "12m"; page?: number; pageSize?: number };
export type LoyaltyDisplayRefusal = { refused: { status: 404 | 409 | 503; errorCode: string; message: string } };

const NOT_CONNECTED: LoyaltyDisplayRefusal = { refused: { status: 409, errorCode: "integritas_not_connected", message: "Connect this installation to Integritas to earn Loyalty Points." } };
const NOT_ENABLED: LoyaltyDisplayRefusal = { refused: { status: 404, errorCode: "loyalty_not_enabled", message: "Loyalty Points are not switched on yet." } };
const UNAVAILABLE: LoyaltyDisplayRefusal = { refused: { status: 503, errorCode: "integritas_unavailable", message: "Loyalty Points could not be loaded. We'll try again." } };

/**
 * Reads this owner's Loyalty Points from Integritas for display (LP-06). A refusal keeps its meaning so the screen
 * shows the right message and never a number it does not have: not connected, not switched on, or unavailable.
 */
export async function readLoyaltyDisplay(resource: LoyaltyDisplayResource, query: LoyaltyDisplayQuery = {}): Promise<{ data: unknown } | LoyaltyDisplayRefusal> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));

  for (const forceRefresh of [false, true]) {
    let access: Awaited<ReturnType<typeof getValidAccessToken>>;
    try {
      access = await getValidAccessToken(forceRefresh ? { forceRefresh } : undefined);
    } catch {
      // A refresh that cannot reach Integritas Connect throws; it must not escape the request.
      return UNAVAILABLE;
    }
    if (!access.ok) return NOT_CONNECTED;
    try {
      return { data: await readLoyaltyResource(access.accessToken, resource, search) };
    } catch (error) {
      if (!(error instanceof IntegritasConnectError)) return UNAVAILABLE;
      if (error.status === 401 && !forceRefresh) continue;
      if (error.status === 401) return NOT_CONNECTED;
      if ([403, 404, 501].includes(error.status)) return NOT_ENABLED;
      return UNAVAILABLE;
    }
  }
  return NOT_CONNECTED;
}
