import { db } from "../../db/database.js";
import { IntegritasConnectError, requestLoyaltyRedemption } from "../integritas-auth/integritas-auth-client.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";
import { isWalletOfThisNode } from "./loyaltyWallet.service.js";

// LP-08 08h: the Integritas redemption routes, passed through with this device's token. Integritas decides every rule;
// this node only adds whether the payout wallet is one of its own (`walletOnThisDevice`) and, for a paid redemption,
// whether its incoming payment is already in this node's Wallet history (`inWallet`, LP-09 09g).

export type LoyaltyRedemptionRefusal = { refused: { status: 400 | 404 | 409 | 429 | 503; errorCode: string; message: string; blockers?: unknown[] } };
type Result = { data: unknown } | LoyaltyRedemptionRefusal;

const refused = (status: LoyaltyRedemptionRefusal["refused"]["status"], errorCode: string, message: string): LoyaltyRedemptionRefusal => ({ refused: { status, errorCode, message } });
const NOT_CONNECTED = refused(409, "integritas_not_connected", "Connect this installation to Integritas to redeem Loyalty Points.");
const UNAVAILABLE = refused(503, "integritas_unavailable", "Integritas could not be reached. Try again later.");
const NOT_AVAILABLE = refused(404, "redemption_not_available", "Redeeming is not available yet.");
const PASSED_THROUGH = [400, 404, 409, 429] as const;

/**
 * One call to Integritas, refreshing the token once on 401. A refusal Integritas names keeps its status and code
 * (`redemption_<code>`); a route Integritas does not have yet reads as not available; anything else is unavailable.
 * Retrying on 401 is safe for mutations: Integritas refused before doing anything, and capture carries its own key.
 */
async function callRedemption(method: "GET" | "POST", path: string, body?: unknown): Promise<Result> {
  for (const forceRefresh of [false, true]) {
    let access: Awaited<ReturnType<typeof getValidAccessToken>>;
    try {
      access = await getValidAccessToken(forceRefresh ? { forceRefresh } : undefined);
    } catch {
      return UNAVAILABLE;
    }
    if (!access.ok) return NOT_CONNECTED;
    try {
      return { data: await requestLoyaltyRedemption(access.accessToken, { method, path, body }) };
    } catch (error) {
      if (!(error instanceof IntegritasConnectError)) return UNAVAILABLE;
      if (error.status === 401 && !forceRefresh) continue;
      if (error.status === 401) return NOT_CONNECTED;
      const status = PASSED_THROUGH.find((candidate) => candidate === error.status);
      if (status && error.code) {
        const refusal = refused(status, `redemption_${error.code}`, error.message);
        if (error.blockers) refusal.refused.blockers = error.blockers;
        return refusal;
      }
      if ([403, 404, 405, 501].includes(error.status)) return NOT_AVAILABLE;
      return UNAVAILABLE;
    }
  }
  return NOT_CONNECTED;
}

/** Every pack's state and every blocker (FR-171), plus whether the payout wallet is on this node. */
export async function readRedemptionOptions(): Promise<Result> {
  const result = await callRedemption("GET", "/options");
  if (!("data" in result)) return result;
  const options = result.data as Record<string, unknown>;
  const walletAddress = typeof options.walletAddress === "string" ? options.walletAddress : null;
  return { data: { ...options, walletOnThisDevice: await isWalletOfThisNode(walletAddress) } };
}

const MINIMA_TOKEN_ID = "0x00";

function hasIncomingWalletRow(txId: unknown): boolean {
  if (typeof txId !== "string" || !txId) return false;
  return db.prepare("SELECT 1 FROM wallet_transactions WHERE txpow_id = ? COLLATE NOCASE AND direction = 'in' AND token_id = ? LIMIT 1")
    .get(txId, MINIMA_TOKEN_ID) !== undefined;
}

/** The caller's redemptions, each with `inWallet`: a paid one whose transaction is an incoming MINIMA row in Wallet history. */
export async function listRedemptions(cursor?: string): Promise<Result> {
  const result = await callRedemption("GET", cursor ? `?${new URLSearchParams({ cursor })}` : "");
  if (!("data" in result)) return result;
  const page = result.data as { items?: unknown };
  if (!Array.isArray(page.items)) return result;
  const items = page.items.map((item: Record<string, unknown>) => ({ ...item, inWallet: item.status === "paid" && hasIncomingWalletRow(item.txId) }));
  return { data: { ...page, items } };
}
export const quoteRedemption = (packLp: number) => callRedemption("POST", "/quote", { packLp });
export const captureRedemption = (input: { quoteId: string; acknowledged: boolean; idempotencyKey: string }) => callRedemption("POST", "", input);
export const cancelRedemption = (id: string) => callRedemption("POST", `/${id}/cancel`, {});
export const declareRedemption = (input: { country: string; adult: boolean; wordingVer: number }) => callRedemption("POST", "/declaration", input);
export const askStockEmail = () => callRedemption("POST", "/stock-email", {});
