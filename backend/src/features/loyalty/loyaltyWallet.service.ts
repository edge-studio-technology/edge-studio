import { IntegritasConnectError, linkLoyaltyWallet, requestLoyaltyWalletChallenge } from "../integritas-auth/integritas-auth-client.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";
import { signTextWithNodeKey } from "../marketplace/marketplace.service.js";
import { runMinimaPathCommand } from "../minima/minima.rpc.js";
import { parseAddressResponse } from "../wallet/wallet.parse.js";
import { isMinimaAddress } from "../../shared/minima-address.js";

// Binds the wallet loyalty rewards are paid to: Integritas issues a challenge, this node signs it with the key behind the
// wallet address, and Integritas checks that the key controls the address. Only a wallet of this node can be bound.

type LoyaltyWalletRefusal = { refused: { status: 400 | 409 | 502 | 503; errorCode: string; message: string } };
export type LoyaltyWalletResult = { bound: true; status: "bound" | "unchanged" | "pending_confirmation"; address: string } | LoyaltyWalletRefusal;

const refused = (status: 400 | 409 | 502 | 503, errorCode: string, message: string): LoyaltyWalletRefusal => ({ refused: { status, errorCode, message } });
const HEX_KEY = /^0x[0-9a-f]+$/i;

/** The wallet to bind and the key that controls it: the given address of this node, or a new address of this node. */
async function readWalletKey(chosen?: string): Promise<{ address: string; publicKey: string } | LoyaltyWalletRefusal> {
  if (chosen === undefined) {
    try {
      const own = parseAddressResponse((await runMinimaPathCommand("getaddress")).body);
      if (own.publicKey && HEX_KEY.test(own.publicKey)) return { address: own.miniAddress, publicKey: own.publicKey };
    } catch {
      // reported below
    }
    return refused(503, "node_cannot_sign", "This node did not give a wallet address to bind. Nothing was changed.");
  }
  let script: Awaited<ReturnType<typeof readSingleKeyScript>>;
  try {
    script = await readSingleKeyScript(chosen);
  } catch {
    return refused(503, "node_cannot_sign", "This node's Minima wallet could not be read. Nothing was changed.");
  }
  if (!script) return refused(400, "wallet_not_on_this_node", "Choose a single-key wallet address of this node's Minima wallet.");
  return script;
}

/** The single-key script behind an address of this node's wallet, or null when the node has none. Throws when the node cannot be read. */
async function readSingleKeyScript(address: string): Promise<{ address: string; publicKey: string } | null> {
  const { body } = await runMinimaPathCommand(`scripts address:${address}`);
  const record = body as { status?: unknown; response?: { simple?: unknown; publickey?: unknown; miniaddress?: unknown } } | null;
  const script = record?.status === true ? record.response : undefined;
  if (script?.simple !== true || typeof script.publickey !== "string" || !HEX_KEY.test(script.publickey) || typeof script.miniaddress !== "string") return null;
  return { address: script.miniaddress, publicKey: script.publickey };
}

/**
 * Whether a payout address belongs to this node's own wallet, by the same `scripts address:` check binding uses (a node
 * has many addresses, so comparing one is not enough). Null when there is no valid address or the node cannot be read.
 */
export async function isWalletOfThisNode(address: string | null): Promise<boolean | null> {
  if (!address || !isMinimaAddress(address)) return null;
  try {
    return (await readSingleKeyScript(address)) !== null;
  } catch {
    return null;
  }
}

export async function bindLoyaltyWallet(chosenAddress?: string): Promise<LoyaltyWalletResult> {
  const chosen = chosenAddress?.trim();
  if (chosen !== undefined && !isMinimaAddress(chosen)) return refused(400, "invalid_address", "Enter a Minima address (Mx… or 0x…).");

  let access: Awaited<ReturnType<typeof getValidAccessToken>>;
  try {
    access = await getValidAccessToken();
  } catch {
    return refused(503, "integritas_unavailable", "Integritas could not be reached. Try again later.");
  }
  if (!access.ok) {
    return access.status === "revoked"
      ? refused(409, "integritas_device_revoked", "This installation's Integritas device was revoked. Reconnect Integritas first.")
      : refused(409, "integritas_not_connected", "Connect this installation to Integritas first.");
  }

  const wallet = await readWalletKey(chosen);
  if ("refused" in wallet) return wallet;

  try {
    const { challenge } = await requestLoyaltyWalletChallenge(access.accessToken);
    const signature = await signTextWithNodeKey(challenge, wallet.publicKey);
    if (!signature) return refused(503, "node_cannot_sign", "This node could not sign with the wallet's key. Nothing was changed.");
    const linked = await linkLoyaltyWallet(access.accessToken, { challenge, address: wallet.address, publicKey: wallet.publicKey, signature });
    return { bound: true, status: linked.status, address: linked.address };
  } catch (error) {
    if (!(error instanceof IntegritasConnectError)) throw error;
    if (error.status === 401) return refused(409, "integritas_device_revoked", "Integritas no longer accepts this installation's device. Reconnect Integritas first.");
    if (error.code === "WALLET_VERIFIER_UNAVAILABLE") return refused(503, "loyalty_wallet_verifier_unavailable", "Integritas cannot check wallet proofs right now. Try again later.");
    if (error.status >= 500) return refused(503, "integritas_unavailable", "Integritas could not be reached. Try again later.");
    return refused(502, "loyalty_wallet_rejected", error.message);
  }
}
