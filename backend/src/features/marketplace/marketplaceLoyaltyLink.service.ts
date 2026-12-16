import { IntegritasConnectError, linkLoyaltySeller } from "../integritas-auth/integritas-auth-client.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";
import { isMarketplaceConfigured, marketplaceRequest, type MarketplaceActor, type MarketplaceResult } from "./marketplace.service.js";

// Links this installation's Marketplace seller to its Integritas account for loyalty points: the Marketplace signs a
// short-lived token naming the seller, and Integritas accepts it with this device's access token. Edge Studio only
// carries the token; it never sees the shared secret.

type LoyaltyLinkRefusal = { refused: { status: 409 | 502 | 503; errorCode: string; message: string } };
export type LoyaltyLinkResult = { linked: true; sellerId: string; attributed: number } | LoyaltyLinkRefusal | MarketplaceResult;

const refused = (status: 409 | 502 | 503, errorCode: string, message: string): LoyaltyLinkRefusal => ({ refused: { status, errorCode, message } });

const UMS_REFUSALS: Record<string, string> = {
  SELLER_TAKEN: "loyalty_seller_taken",
  ACCOUNT_HAS_OTHER_SELLER: "loyalty_account_has_other_seller",
  TOKEN_USED: "loyalty_token_used",
};

export async function linkMarketplaceSellerToLoyalty(actor: MarketplaceActor): Promise<LoyaltyLinkResult> {
  if (!isMarketplaceConfigured()) return refused(503, "marketplace_not_configured", "The marketplace is not configured on this installation");

  const access = await getValidAccessToken();
  if (!access.ok) {
    return access.status === "revoked"
      ? refused(409, "integritas_device_revoked", "This installation's Integritas device was revoked. Reconnect Integritas first.")
      : refused(409, "integritas_not_connected", "Connect this installation to Integritas first.");
  }

  const market = await marketplaceRequest("GET", "/api/publisher/loyalty-link", actor);
  if (market.status !== 200) return market;
  const linkToken = (market.body as { token?: unknown } | null)?.token;
  if (typeof linkToken !== "string" || !linkToken) return refused(502, "marketplace_bad_response", "The marketplace did not return a loyalty link token.");

  try {
    const linked = await linkLoyaltySeller(access.accessToken, linkToken);
    return { linked: true, sellerId: linked.marketplaceSellerId, attributed: linked.attributed };
  } catch (error) {
    if (!(error instanceof IntegritasConnectError)) throw error;
    const known = error.code ? UMS_REFUSALS[error.code] : undefined;
    if (error.status === 409 && known) return refused(409, known, error.message);
    if (error.code === "TOKEN_INVALID") return refused(502, "loyalty_link_rejected", "Integritas rejected the marketplace's loyalty link token. The two services may not share the same link secret.");
    if (error.status === 401) return refused(409, "integritas_device_revoked", "Integritas no longer accepts this installation's device. Reconnect Integritas first.");
    if (error.status >= 500) return refused(503, "integritas_unavailable", "Integritas could not be reached. Try again later.");
    return refused(502, "loyalty_link_rejected", error.message);
  }
}
