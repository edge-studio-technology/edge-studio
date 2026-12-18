import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env } from "../../config/env.js";
import { fetchJsonWithTimeout } from "../../shared/http.js";
import type { UserRole } from "../auth/auth.types.js";
import { getDataSource, listDataSources, type DataSourceRecord } from "../data-sources/dataSources.repository.js";
import { getReadyProofsForDataSource, listNewestReadyProofsForDataSource } from "../integritas/integritas.repository.js";
import { runMinimaPathCommand } from "../minima/minima.rpc.js";
import { isMinimaAddress } from "../../shared/minima-address.js";
import { parseAddressResponse } from "../wallet/wallet.parse.js";
import { stampedSourceFile } from "../integritas/integritas.service.js";
import { sha3HashHex } from "../../shared/crypto.js";
import {
  clearMarketplaceConnection,
  getMarketplaceConnection,
  isAllowedMarketplaceUrl,
  saveMarketplaceConnection,
  type MarketplaceConnection,
} from "./marketplaceConnection.service.js";
import { withoutTrailingSlashes } from "../../shared/format.js";

// The Data Marketplace is a separate service. Edge Studio's backend is its only client here: it holds the
// installation key, states the acting user and role on every call, and pushes this installation's data sources.
// The marketplace URL is deployment configuration, so it uses fetchJsonWithTimeout, not the egress policy (ADR 0014).

export type MarketplaceRole = "owner" | "publisher" | "viewer";
export type MarketplaceActor = { userId: string; role: MarketplaceRole };
/** `status` 0 means the marketplace could not be reached. */
// next: the marketplace's X-Next-Cursor, when the answer is one page of a longer list.
export type MarketplaceResult = { status: number; body: unknown; next?: string | null };

const REQUEST_TIMEOUT_MS = 10_000;
const SYNC_DELAY_MS = 1_000;
const SYNC_RETRY_MS = 60_000;
/** Edge Studio itself, for pushes and delivery-service relays that no signed-in user makes. */
export const SYSTEM_USER_ID = "edge-studio";

/** Edge Studio has only `admin` today; it owns the installation. Anything else is read-only. */
export function marketplaceRoleFor(role: UserRole | string): MarketplaceRole {
  return role === "admin" ? "owner" : "viewer";
}

export function isMarketplaceConfigured() {
  const connection = getMarketplaceConnection();
  return !!connection.key && isAllowedMarketplaceUrl(connection.url);
}

/** The marketplace's address without a trailing slash; "" while not connected. */
export const marketplaceBaseUrl = () => withoutTrailingSlashes(getMarketplaceConnection().url);

// connection: the one in use, or one to be checked before it is saved (connectMarketplace).
export async function marketplaceRequest(method: string, path: string, actor: MarketplaceActor, body?: unknown, connection: MarketplaceConnection = getMarketplaceConnection()): Promise<MarketplaceResult> {
  try {
    const { response, body: parsed } = await fetchJsonWithTimeout(
      `${withoutTrailingSlashes(connection.url)}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${connection.key}`,
          "X-Edge-Studio-User": actor.userId,
          "X-Edge-Studio-Role": actor.role,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error", // the key is never sent on to another address
      },
      REQUEST_TIMEOUT_MS
    );
    return { status: response.status, body: parsed, next: response.headers?.get("x-next-cursor") ?? null };
  } catch {
    return { status: 0, body: null };
  }
}

/** Constant-time check of the delivery service's `Authorization: Bearer <secret>`. Refuses all while the secret
 * is unset or shorter than 32 characters: whoever holds it decides where buyers are sent. */
export const MIN_DELIVERY_SECRET_LENGTH = 32;
export function isDeliveryAuthorized(header: string | undefined) {
  const secret = env.marketplaceDeliverySecret;
  const given = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  if (!secret || secret.length < MIN_DELIVERY_SECRET_LENGTH || !given) return false;
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(given), digest(secret));
}

// ---- Source push: the marketplace never reads Edge Studio, so every change to a source or its proofs is pushed.

const isOutputTarget = (source: DataSourceRecord) => source.type.endsWith("-output") || source.type === "spi-display";

/** The local node's first managed signing key: the key the marketplace shows as the attesting node. */
export async function readNodePublicKey() {
  try {
    const { body } = await runMinimaPathCommand("keys");
    const keys = (body as { response?: { keys?: unknown } } | null)?.response?.keys;
    if (!Array.isArray(keys)) return null;
    const key = keys.find((item) => /^0x[0-9a-f]+$/i.test(String((item as { publickey?: unknown } | null)?.publickey ?? ""))) as { publickey: string } | undefined;
    return key?.publickey ?? null;
  } catch {
    return null;
  }
}

// A Raspberry Pi takes about 3.8 s to sign (Minima 1.1.2.31), too close to the 5 s default RPC timeout.
const SIGN_TIMEOUT_MS = 30_000;

/** Signs text (as UTF-8 hex, as the marketplace's `verify` expects) with the node's managed key. Null when it cannot. */
export async function signTextWithNodeKey(text: string, publicKey: string): Promise<string | null> {
  try {
    const signed = await runMinimaPathCommand(`sign publickey:${publicKey} data:0x${Buffer.from(text, "utf8").toString("hex").toUpperCase()}`, SIGN_TIMEOUT_MS);
    // The node answers `sign` with the signature itself as `response` (checked live on Minima 1.1.2.6 and 1.1.2.31).
    const body = signed.body as { status?: unknown; response?: unknown } | null;
    return body?.status === true && typeof body.response === "string" && body.response ? body.response : null;
  } catch {
    return null;
  }
}

/** PUT body for one source. Null when its proof exists but the node key cannot be read (retry, do not downgrade). */
export function sourcePushBody(source: DataSourceRecord, nodePublicKey: string | null) {
  const { count, latest } = getReadyProofsForDataSource(source.id);
  if (latest?.proof_uid && !nodePublicKey) return null;
  return {
    name: source.name,
    verified: count > 0,
    attestations: count,
    proof: latest?.proof_uid
      ? { nodePublicKey, reference: `integritas:uid:${latest.proof_uid}`, fingerprint: latest.hash, attestedAt: latest.created_at }
      : null,
  };
}

const system: MarketplaceActor = { userId: SYSTEM_USER_ID, role: "owner" };

/** Pushes one source (or removes it when deleted or an output target). True when it should be retried. */
async function pushSource(id: string, nodeKey: () => Promise<string | null>) {
  const path = `/api/integration/sources/${encodeURIComponent(id)}`;
  // The node key is read first and the source after it: a source deleted during that wait is removed, never
  // pushed again with stale data.
  const key = getDataSource(id) ? await nodeKey() : null;
  const source = getDataSource(id);
  let result: MarketplaceResult;
  if (!source || isOutputTarget(source)) {
    result = await marketplaceRequest("DELETE", path, system);
    if (result.status === 404) return false;
  } else {
    const body = sourcePushBody(source, key);
    if (!body) return true;
    result = await marketplaceRequest("PUT", path, system, body);
  }
  if (result.status === 0 || result.status >= 500) return true;
  if (result.status >= 400) console.warn(`Marketplace refused source ${id}: HTTP ${result.status}`, result.body);
  return false;
}

const queued = new Set<string>();
let timer: NodeJS.Timeout | null = null;
let dueAt = 0;
let running = false; // one flush at a time

// A sooner push replaces a later one already planned (a new change is not held behind a 60 s retry).
function schedule(delayMs: number) {
  if (timer && dueAt <= Date.now() + delayMs) return;
  if (timer) clearTimeout(timer);
  dueAt = Date.now() + delayMs;
  timer = setTimeout(() => void flushMarketplaceSync(), delayMs);
  timer.unref?.();
}

/** Queues sources for a push shortly; changes in quick succession share one push. No-op when not configured. */
export function queueMarketplaceSourceSync(...ids: string[]) {
  if (!isMarketplaceConfigured() || ids.length === 0) return;
  ids.forEach((id) => queued.add(id));
  schedule(SYNC_DELAY_MS);
}

export async function flushMarketplaceSync() {
  if (!isMarketplaceConfigured()) return queued.clear(); // disconnected meanwhile: nothing to push, no retries
  if (running) return; // the running flush, or the push it schedules, picks up what was queued meanwhile
  running = true;
  if (timer) clearTimeout(timer);
  timer = null;
  try {
  let key: Promise<string | null> | null = null;
  const nodeKey = () => (key ??= readNodePublicKey());
  let retry = false;
  for (const id of [...queued]) {
    queued.delete(id);
    if (await pushSource(id, nodeKey)) {
      queued.add(id);
      retry = true;
    }
  }
  // ponytail: in-memory queue; a restart drops pending removals (start-up pushes current sources again).
  if (retry) schedule(SYNC_RETRY_MS);
  } finally {
    running = false;
  }
}

export function startMarketplaceSourceSync() {
  // Queue outputs too so an older build that pushed one removes that stale marketplace record on restart.
  queueMarketplaceSourceSync(...listDataSources().map((source) => source.id));
}

export function stopMarketplaceSourceSync() {
  if (timer) clearTimeout(timer);
  timer = null;
  queued.clear();
}

// ---- ADR 0046: the publisher that ships with Edge Studio asks this backend what to serve.
// The relay credential comes from the marketplace once, with the installation key, and is kept in a private file:
// asking again would replace it and disconnect the running publisher. Sources, streams and files are derived from
// this installation's own data, so nobody writes the publisher's configuration by hand.

export type PublisherConfig = {
  relay: { url: string; publisherId: string; secret: string } | null;
  sources: string[];
  streams: Record<string, string>;
  files: Record<string, { path: string; fingerprint: string }>;
  marketplaceUrl: string | null; // the publisher checks buyers' access here; null while not connected
};
// url is null on a marketplace without a relay: the credential is kept anyway, because it names the seller (#1576).
type RelayCredential = { url: string | null; publisherId: string; secret: string };

let relayCredential: RelayCredential | null = null;
export const publisherCredentialFile = () => path.join(env.dataDir, "marketplace-relay-credential.json");

const isCredential = (v: unknown): v is RelayCredential =>
  !!v &&
  typeof v === "object" &&
  ((v as Record<string, unknown>).url === null || (typeof (v as Record<string, unknown>).url === "string" && (v as Record<string, string>).url !== "")) &&
  ["publisherId", "secret"].every((k) => typeof (v as Record<string, unknown>)[k] === "string" && (v as Record<string, string>)[k] !== "");

// A credential belongs to the installation that asked for it: after a new installation key (a revoked one replaced),
// the relay refuses the old one. The file names the key it was issued for by a hash, never the key itself.
const installationKeyId = () => crypto.createHash("sha256").update(getMarketplaceConnection().key).digest("hex").slice(0, 16);

function keptRelayCredential(): RelayCredential | null {
  if (relayCredential) return relayCredential;
  try {
    const saved = JSON.parse(fs.readFileSync(publisherCredentialFile(), "utf8")) as { forKey?: unknown; credential?: unknown };
    if (saved.forKey === installationKeyId() && isCredential(saved.credential)) return (relayCredential = saved.credential);
  } catch {
    // none kept yet
  }
  return null;
}

/** The seller this installation publishes as, once the marketplace has issued the relay credential (it names it). */
export const knownSellerId = () => (isMarketplaceConfigured() ? keptRelayCredential()?.publisherId ?? null : null);

// One request at a time: two would each replace the credential the other was issued.
let askingForRelayCredential: Promise<RelayCredential | null> | null = null;

function relayCredentialForPublisher(): Promise<RelayCredential | null> {
  const kept = keptRelayCredential();
  if (kept) return Promise.resolve(kept);
  askingForRelayCredential ??= askForRelayCredential().finally(() => (askingForRelayCredential = null));
  return askingForRelayCredential;
}

async function askForRelayCredential(): Promise<RelayCredential | null> {
  const askedFor = installationKeyId();
  const result = await marketplaceRequest("POST", "/api/integration/relay-credential", system, {});
  // Connected with another key (or disconnected) while asking: this credential is the previous seller's.
  if (installationKeyId() !== askedFor) return null;
  const body = result.body as { relayUrl?: unknown; publisherId?: unknown; secret?: unknown } | null;
  const issued = { url: body?.relayUrl ?? null, publisherId: body?.publisherId, secret: body?.secret };
  // A marketplace without relay credentials (404): nothing kept. Without a relay (url null): the publisher runs without one.
  if (result.status !== 201 || !isCredential(issued)) return null;
  fs.mkdirSync(path.dirname(publisherCredentialFile()), { recursive: true });
  fs.writeFileSync(publisherCredentialFile(), `${JSON.stringify({ forKey: installationKeyId(), credential: issued })}\n`, { mode: 0o600 });
  fs.chmodSync(publisherCredentialFile(), 0o600);
  return (relayCredential = issued);
}

/** This installation's listings, every page (as the routes' forwardList reads them). Throws when unreachable. */
async function listOwnListings(): Promise<{ id: string; type: string; sourceId: string; state: string }[]> {
  const all: { id: string; type: string; sourceId: string; state: string }[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page++) {
    const result = await marketplaceRequest("GET", `/api/publisher/listings?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, system);
    if (result.status !== 200 || !Array.isArray(result.body)) throw new Error(`Marketplace listings unavailable (HTTP ${result.status})`);
    all.push(...(result.body as typeof all));
    cursor = result.next ?? null;
    if (!cursor) break;
  }
  return all;
}

/** What the publisher gets while Edge Studio is not connected: nothing to serve, and no marketplace to ask. */
export const IDLE_PUBLISHER_CONFIG: PublisherConfig = { relay: null, sources: [], streams: {}, files: {}, marketplaceUrl: null };

export async function getPublisherConfig(): Promise<PublisherConfig> {
  const sources = listDataSources().filter((source) => !isOutputTarget(source)).map((source) => source.id);
  const listings = await listOwnListings();
  const credential = await relayCredentialForPublisher();
  const relay = credential?.url ? { url: credential.url, publisherId: credential.publisherId, secret: credential.secret } : null;
  // A paused listing keeps serving buyers who already have access; an unpublished one is gone.
  const streams = Object.fromEntries(
    listings.filter((l) => l.type === "stream" && (l.state === "published" || l.state === "paused") && sources.includes(l.sourceId)).map((l) => [l.id, l.sourceId]),
  );
  // Files: live file listings whose data file is kept here (step 6, A20), at the path where the publisher mounts them.
  const kept = readListingFiles();
  const files = Object.fromEntries(
    listings
      .filter((l) => l.type === "file" && (l.state === "published" || l.state === "paused") && Object.hasOwn(kept, l.id))
      .map((l) => [l.id, { path: path.join(env.publisherListingFilesDir, kept[l.id].file), fingerprint: kept[l.id].fingerprint }]),
  );
  return { relay, sources, streams, files, marketplaceUrl: marketplaceBaseUrl() };
}

// ---- ADR 0046 step 6, A20: a file listing's data file, attached by Edge Studio. Kept under DATA_DIR/marketplace-files
// with an index the backend reads; the publisher sees the folder at env.publisherListingFilesDir.
const MAX_LISTING_FILE_BYTES = 100 * 1024 * 1024; // the publisher serves files up to 100 MB (TC-FR16-08)
// readingAt and proofUid: the stamped reading it is (A20). A file uploaded by hand before A20 has uploadedAt instead.
export type ListingFile = { file: string; fingerprint: string; size: number; attachedAt?: string; uploadedAt?: string; readingAt?: string; proofUid?: string | null };
export const listingFilesFolder = () => path.join(env.dataDir, "marketplace-files");
const listingFilesIndex = () => path.join(listingFilesFolder(), "listing-files.json");

export function readListingFiles(): Record<string, ListingFile> {
  try {
    const parsed = JSON.parse(fs.readFileSync(listingFilesIndex(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, ListingFile>) : {};
  } catch {
    return {};
  }
}

function writeListingFiles(index: Record<string, ListingFile>) {
  const temporary = `${listingFilesIndex()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(index, null, 2)}\n`);
  fs.renameSync(temporary, listingFilesIndex());
}

const READINGS_TRIED = 20; // a reading that cannot be rebuilt (a camera image deleted since) is skipped for the next
export const NO_STAMPED_READING = "This source has no Integritas-stamped reading yet. Publish once its first stamp is confirmed.";
type AttachRefusal = { status: 404 | 422 | 503; error: string; errorCode: string };

/** A20: keeps the newest reading of the listing's source that is confirmed on chain as its data file, byte for byte as
 * stamped, so a buyer can verify what they download. Replaces the previous file. */
export async function attachNewestStampedReading(listingId: string): Promise<{ status: 201; body: { listingId: string } & ListingFile } | AttachRefusal> {
  let listing: { id: string; type: string; sourceId: string } | undefined;
  try {
    listing = (await listOwnListings()).find((l) => l.id === listingId);
  } catch {
    return { status: 503, error: "The marketplace could not be reached, so the listing could not be checked. Nothing was attached.", errorCode: "marketplace_unavailable" };
  }
  if (!listing) return { status: 404, error: "No listing of this installation has that id.", errorCode: "marketplace_invalid_listing_file" };
  if (listing.type !== "file") return { status: 422, error: "Only a Dataset/File listing has a data file.", errorCode: "marketplace_invalid_listing_file" };
  for (const proof of listNewestReadyProofsForDataSource(listing.sourceId, READINGS_TRIED)) {
    const source = await stampedSourceFile(proof).catch(() => null);
    if (!source || source.bytes.length > MAX_LISTING_FILE_BYTES || sha3HashHex(source.bytes) !== proof.hash) continue;
    const entry = storeListingFile(listingId, source.bytes, path.extname(source.name), { readingAt: proof.created_at, proofUid: proof.proof_uid });
    return { status: 201, body: { listingId, ...entry } };
  }
  return { status: 422, error: NO_STAMPED_READING, errorCode: "marketplace_no_stamped_reading" };
}

function storeListingFile(listingId: string, bytes: Buffer, extension: string, reading: { readingAt: string; proofUid: string | null }): ListingFile {
  const fingerprint = sha3HashHex(bytes);
  const folder = listingFilesFolder();
  fs.mkdirSync(folder, { recursive: true });
  const name = `${listingId.replace(/[^\w-]/g, "_")}-${fingerprint}${extension.replace(/[^\w.]/g, "")}`;
  fs.writeFileSync(path.join(folder, name), bytes);
  const index = readListingFiles();
  const previous = index[listingId]?.file;
  const entry: ListingFile = { file: name, fingerprint, size: bytes.length, attachedAt: new Date().toISOString(), ...reading };
  writeListingFiles({ ...index, [listingId]: entry });
  if (previous && previous !== name) fs.rmSync(path.join(folder, previous), { force: true });
  return entry;
}

/** A19: the file listings whose data file is kept here and still on disk, so the publisher can deliver them. */
export function listingIdsWithDataFile(): string[] {
  return Object.entries(readListingFiles())
    .filter(([, kept]) => fs.existsSync(path.join(listingFilesFolder(), kept.file)))
    .map(([listingId]) => listingId);
}

/** LP-12c: the kept data file's size and fingerprint, sent with a publish so the listing can earn loyalty points (FR-78);
 * null when no file is kept here (a stream, or a file that went missing). */
export function keptListingFileFacts(listingId: string): { sizeBytes: number; fingerprint: string } | null {
  const kept = readListingFiles()[listingId];
  if (!kept || !fs.existsSync(path.join(listingFilesFolder(), kept.file))) return null;
  return { sizeBytes: kept.size, fingerprint: kept.fingerprint };
}

/** A19: true when the listing is one of this installation's file listings and has no data file here yet. Throws when
 * the marketplace cannot be reached. */
export async function fileListingLacksDataFile(listingId: string): Promise<boolean> {
  const listing = (await listOwnListings()).find((l) => l.id === listingId);
  return listing?.type === "file" && !listingIdsWithDataFile().includes(listingId);
}

// ---- #1576: the node key signs only Marketplace challenges for this seller, never other text the Marketplace sends.
export type ChallengeRefusal = { status: 502 | 503; message: string; errorCode: string };

/** Null when `text` is a challenge of this kind for this installation's seller; otherwise why it must not be signed. */
export async function refuseUnexpectedChallenge(kind: "loyalty-link" | "wallet-binding", text: unknown): Promise<ChallengeRefusal | null> {
  const sellerId = (await relayCredentialForPublisher())?.publisherId;
  if (!sellerId) return { status: 503, message: "This installation does not know its Marketplace seller id yet, so it cannot check the Marketplace's challenge. Nothing was signed.", errorCode: "marketplace_seller_unknown" };
  const prefix = `edge-marketplace-${kind}:${sellerId}:`;
  if (typeof text === "string" && text.length > prefix.length && text.startsWith(prefix)) return null;
  return { status: 502, message: "The Marketplace sent a challenge that is not for this seller. Nothing was signed.", errorCode: "marketplace_unexpected_challenge" };
}

// ---- A15: the payout wallet. The marketplace pins the node key that signs the first binding and accepts a later
// change only with that key, so the wallet is always set from here, signed by this node.
type PayoutWalletRefusal = { refused: { status: 400 | 502 | 503; message: string; errorCode: string } };

/** Sets where marketplace earnings are paid: the chosen address, or one of this node's own. */
export async function setPayoutWallet(actor: MarketplaceActor, chosen?: string): Promise<MarketplaceResult | PayoutWalletRefusal> {
  const publicKey = await readNodePublicKey();
  if (!publicKey) return { refused: { status: 503, message: "This node has no managed Minima key to sign the payout wallet with. Nothing was changed.", errorCode: "node_cannot_sign" } };
  let address = chosen;
  if (address === undefined) {
    try {
      address = parseAddressResponse((await runMinimaPathCommand("getaddress")).body).miniAddress;
    } catch {
      return { refused: { status: 503, message: "This node did not give an address for payouts. Nothing was changed.", errorCode: "node_cannot_sign" } };
    }
  }
  if (!isMinimaAddress(address)) return { refused: { status: 400, message: "Enter a Minima address (Mx… or 0x…).", errorCode: "invalid_address" } };
  const challenge = await marketplaceRequest("POST", "/api/publisher/payout-wallet/challenge", actor, {});
  const text = (challenge.body as { challenge?: unknown } | null)?.challenge;
  if (challenge.status !== 201) return challenge;
  const unexpected = await refuseUnexpectedChallenge("wallet-binding", text);
  if (unexpected) return { refused: unexpected };
  const signature = await signTextWithNodeKey(text as string, publicKey);
  if (!signature) return { refused: { status: 503, message: "This node could not sign the payout wallet with its managed Minima key. Nothing was changed.", errorCode: "node_cannot_sign" } };
  return marketplaceRequest("PUT", "/api/publisher/payout-wallet", actor, { address, publicKey, signature });
}

/** After a publish: when no payout wallet is set yet, sets this node's own address, so earnings have somewhere to go. */
export async function ensurePayoutWallet() {
  const current = await marketplaceRequest("GET", "/api/publisher/payout-wallet", system);
  if (current.status !== 200 || (current.body as { address?: unknown } | null)?.address !== null) return;
  const result = await setPayoutWallet(system);
  if ("refused" in result || result.status >= 400) console.warn("Could not set the marketplace payout wallet", "refused" in result ? result.refused.errorCode : `HTTP ${result.status}`);
}

export function resetPublisherCredentialForTests(opts: { keepFile?: boolean } = {}) {
  relayCredential = null;
  if (!opts.keepFile) fs.rmSync(publisherCredentialFile(), { force: true });
}

// ---- Connecting in the app (ADR 0049). The marketplace confirms the key before it is saved. A new key or a disconnect
// drops the relay credential, so the publisher gets the new seller's credential (or none) with its next refresh.
type ConnectionRefusal = { status: 409 | 422 | 502 | 503; error: string; errorCode: string };
const SET_BY_INSTALLATION: ConnectionRefusal = { status: 409, error: "This installation's marketplace connection is set by its environment file, so it cannot be changed here.", errorCode: "marketplace_connection_from_env" };

function forgetRelayCredential() {
  relayCredential = null;
  fs.rmSync(publisherCredentialFile(), { force: true });
}

export async function connectMarketplace(url: string, key: string): Promise<{ status: 200 } | ConnectionRefusal> {
  if (getMarketplaceConnection().source === "env") return SET_BY_INSTALLATION;
  const candidate: MarketplaceConnection = { url, key, source: "app" };
  const result = await marketplaceRequest("GET", "/api/publisher/listings?limit=1", system, undefined, candidate);
  if (result.status === 0) return { status: 503, error: "The marketplace could not be reached at this address. Nothing was saved.", errorCode: "marketplace_unavailable" };
  if (result.status === 401 || result.status === 403) return { status: 422, error: "The marketplace refused this installation key. Check that it was copied in full and has not been revoked.", errorCode: "marketplace_key_refused" };
  if (result.status !== 200) return { status: 502, error: `The marketplace answered HTTP ${result.status}. Nothing was saved.`, errorCode: "marketplace_unexpected_answer" };
  saveMarketplaceConnection(url, key);
  forgetRelayCredential();
  startMarketplaceSourceSync();
  return { status: 200 };
}

export function disconnectMarketplace(): { status: 200 } | ConnectionRefusal {
  if (getMarketplaceConnection().source === "env") return SET_BY_INSTALLATION;
  clearMarketplaceConnection();
  forgetRelayCredential();
  stopMarketplaceSourceSync();
  queued.clear();
  return { status: 200 };
}
