import { Router, type Request, type RequestParamHandler, type Response } from "express";
import { badRequest, sendApiError, unauthorized } from "../../shared/api-error.js";
import { appError, systemError } from "../../shared/structured-error.js";
import { requireRole } from "../auth/auth.middleware.js";
import fs from "node:fs";
import { deliveryReadRateLimiter, fileOperationRateLimiter, webhookRateLimiter } from "../auth/rate-limit.middleware.js";
import { upload } from "../integritas/upload.middleware.js";
import { submitQuestDelivery } from "./questDelivery.service.js";
import { linkMarketplaceSellerToLoyalty } from "./marketplaceLoyaltyLink.service.js";
import { getMarketplaceConnection, isAllowedMarketplaceUrl } from "./marketplaceConnection.service.js";
import { listSourceReadingsAfter } from "../data-reads/dataReads.repository.js";
import { getDataSource } from "../data-sources/dataSources.repository.js";
import {
  isDeliveryAuthorized,
  isMarketplaceConfigured,
  marketplaceRequest,
  marketplaceRoleFor,
  SYSTEM_USER_ID,
  ensurePayoutWallet,
  fileListingLacksDataFile,
  setPayoutWallet,
  getPublisherConfig,
  listingIdsWithDataFile,
  keptListingFileFacts,
  readListingFiles,
  attachNewestStampedReading,
  connectMarketplace,
  disconnectMarketplace,
  IDLE_PUBLISHER_CONFIG,
  knownSellerId,
  marketplaceBaseUrl,
  type MarketplaceActor,
  type MarketplaceResult,
} from "./marketplace.service.js";
import { withoutTrailingSlashes } from "../../shared/format.js";

// Signed-in browser routes: a fixed allowlist of marketplace calls, made with the installation key on behalf of
// the session user. Never a generic proxy. The payout wallet is set here, signed by this node (A15).
export const marketplaceRouter = Router();
// Called by the publisher's delivery service with MARKETPLACE_DELIVERY_SECRET; mounted before requireAuth.
export const marketplaceDeliveryRouter = Router();

const id = (value: string) => encodeURIComponent(value);

// Ids are checked before anything is forwarded. Encoding makes most characters harmless, but not a segment that
// is only dots: fetch would collapse it, so "/sources/../delivery" could reach a path outside the allowlist.
const validId: RequestParamHandler = (_req, res, next, value: string) =>
  value.length > 0 && value.length <= 128 && !/^\.+$/.test(value) && !/[/\\]/.test(value) ? next() : badRequest(res, "Invalid id", { field: "id" });
marketplaceRouter.param("id", validId);
marketplaceDeliveryRouter.param("id", validId);

/** Answers with the marketplace's result: 2xx and 4xx as given, unreachable or 5xx as a clean 503. */
function relay(res: Response, result: MarketplaceResult) {
  if (result.status === 0 || result.status >= 500) {
    return sendApiError(res, 503, systemError({ type: "dependency_unavailable", message: "Marketplace service unavailable" }), { errorCode: "marketplace_unavailable" });
  }
  if (result.status >= 400) {
    const body = (result.body && typeof result.body === "object" ? result.body : {}) as { error?: unknown; field?: unknown; message?: unknown };
    const code = typeof body.error === "string" ? body.error : "error";
    const field = typeof body.field === "string" ? body.field : undefined;
    const message = typeof body.message === "string" ? body.message : field ? `The marketplace rejected the ${field} field.` : `The marketplace refused the request (${code}).`;
    // errorCode keeps a marketplace 401 from being read as an expired Edge Studio session by the browser.
    return sendApiError(res, result.status, appError({ type: code, message, context: field ? { field } : undefined }), { errorCode: `marketplace_${code}`, field });
  }
  return res.status(result.status).json(result.body);
}

/** A list from the marketplace, read whole: it answers in pages (at most 100), linked by X-Next-Cursor. Up to 50 pages. */
function forwardList(actor: (req: Request) => MarketplaceActor, path: (req: Request) => string) {
  return async (req: Request, res: Response) => {
    if (!isMarketplaceConfigured()) {
      return sendApiError(res, 503, systemError({ type: "not_configured", message: "The marketplace is not configured on this installation" }), { errorCode: "marketplace_not_configured" });
    }
    const base = path(req);
    const all: unknown[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page++) {
      const url: string = `${base}${base.includes("?") ? "&" : "?"}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const result = await marketplaceRequest("GET", url, actor(req));
      if (result.status !== 200 || !Array.isArray(result.body)) return relay(res, result);
      all.push(...result.body);
      cursor = result.next ?? null;
      if (!cursor) break;
    }
    return relay(res, { status: 200, body: all });
  };
}

function forward(actor: (req: Request) => MarketplaceActor, method: string, path: (req: Request) => string, body?: (req: Request) => unknown) {
  return async (req: Request, res: Response) => {
    if (!isMarketplaceConfigured()) {
      return sendApiError(res, 503, systemError({ type: "not_configured", message: "The marketplace is not configured on this installation" }), { errorCode: "marketplace_not_configured" });
    }
    return relay(res, await marketplaceRequest(method, path(req), actor(req), body?.(req)));
  };
}

const sessionActor = (req: Request): MarketplaceActor => ({ userId: req.user!.id, role: marketplaceRoleFor(req.user!.role) });

// The URL is public (Buy opens the marketplace website); the key and delivery secret never leave the backend.
// source: "env" (set by the installation, read-only here), "app" (connected in the app) or "none".
function marketplaceStatus(req: Request) {
  const configured = isMarketplaceConfigured();
  return {
    configured,
    url: configured ? marketplaceBaseUrl() : null,
    role: marketplaceRoleFor(req.user!.role),
    source: getMarketplaceConnection().source,
    sellerId: knownSellerId(),
  };
}
marketplaceRouter.get("/status", (req, res) => res.json(marketplaceStatus(req)));

// ADR 0049: an admin connects this installation with the key the marketplace operator issued. The key is checked
// with the marketplace before it is saved (encrypted), and never sent back.
marketplaceRouter.put("/connection", requireRole("admin"), async (req, res, next) => {
  const url = typeof req.body?.url === "string" ? withoutTrailingSlashes(req.body.url.trim()) : "";
  const key = typeof req.body?.key === "string" ? req.body.key.trim() : "";
  if (!isAllowedMarketplaceUrl(url)) return badRequest(res, "Enter the marketplace's https address", { field: "url" });
  if (!/^\S{1,512}$/.test(key)) return badRequest(res, "Paste the installation key the marketplace operator gave you", { field: "key" });
  try {
    const outcome = await connectMarketplace(url, key);
    if (outcome.status !== 200) return sendApiError(res, outcome.status, appError({ type: "marketplace_connection", message: outcome.error }), { errorCode: outcome.errorCode });
    return res.json(marketplaceStatus(req));
  } catch (error) {
    next(error);
  }
});
marketplaceRouter.delete("/connection", requireRole("admin"), (req, res) => {
  const outcome = disconnectMarketplace();
  if (outcome.status !== 200) return sendApiError(res, outcome.status, appError({ type: "marketplace_connection", message: outcome.error }), { errorCode: outcome.errorCode });
  return res.json(marketplaceStatus(req));
});

// The marketplace answers lists in pages; these read them whole (forwardList).
marketplaceRouter.get("/publisher/sources", forwardList(sessionActor, () => "/api/publisher/sources"));
marketplaceRouter.get("/publisher/listings", forwardList(sessionActor, () => "/api/publisher/listings"));
// The earnings answer is one document (transactions, totals, payout credit), not a paged list.
marketplaceRouter.get("/publisher/earnings", forward(sessionActor, "GET", () => "/api/publisher/earnings"));
// The marketplace's rights-to-sell declaration (its X-05), shown before a listing is published.
marketplaceRouter.get("/publisher/rights-declaration", forward(sessionActor, "GET", () => "/api/publisher/rights-declaration"));
marketplaceRouter.post("/publisher/listings", requireRole("admin"), forward(sessionActor, "POST", () => "/api/publisher/listings", (req) => req.body));
marketplaceRouter.patch("/publisher/listings/:id", requireRole("admin"), forward(sessionActor, "PATCH", (req) => `/api/publisher/listings/${id(req.params.id)}`, (req) => req.body));
// A19: a file listing is published only once it has a data file here, so the catalogue never offers a file with nothing
// to deliver; A20: one is attached first, the newest stamped reading of its source. When the marketplace cannot be
// asked, the publish goes on to it and it answers itself.
async function requireDataFileToPublish(req: Request, res: Response, next: () => void) {
  if (req.body?.to !== "published" || !isMarketplaceConfigured()) return next();
  let lacking: boolean;
  try {
    lacking = await fileListingLacksDataFile(req.params.id);
  } catch {
    return next();
  }
  if (!lacking) return next();
  const attached = await attachNewestStampedReading(req.params.id).catch((error: unknown) => {
    console.error("Marketplace: attaching a listing's data file failed", error instanceof Error ? error.message : error);
    return null;
  });
  if (attached?.status === 201) return next();
  const message = attached?.error ?? "The listing's data file could not be attached. Try again.";
  return sendApiError(res, 422, appError({ type: "data_file_required", message }), { errorCode: "data_file_required" });
}
// A15: once something is published, earnings need a payout wallet; the first one is this node's own address.
function setPayoutWalletAfterPublish(req: Request, res: Response, next: () => void) {
  if (req.body?.to === "published") res.on("finish", () => (res.statusCode === 200 ? void ensurePayoutWallet().catch(() => undefined) : undefined));
  next();
}
marketplaceRouter.post(
  "/publisher/listings/:id/transitions",
  requireRole("admin"),
  requireDataFileToPublish,
  setPayoutWalletAfterPublish,
  // Only the target state, and for a publish the version of the rights declaration the user accepted (a whole number)
  // and the kept data file's size and fingerprint (LP-12c), never a file the browser describes.
  forward(sessionActor, "POST", (req) => `/api/publisher/listings/${id(req.params.id)}/transitions`, (req) => {
    const file = req.body?.to === "published" ? keptListingFileFacts(req.params.id) : null;
    return {
      to: req.body?.to,
      ...(Number.isInteger(req.body?.acceptDeclaration) && { acceptDeclaration: req.body.acceptDeclaration }),
      ...(file && { file }),
    };
  })
);

// Links this installation's Marketplace seller to its Integritas account, for loyalty points. Owner only, like the wallet.
marketplaceRouter.post("/loyalty-link", requireRole("admin"), async (req, res) => {
  const result = await linkMarketplaceSellerToLoyalty(sessionActor(req));
  if ("linked" in result) return res.json({ sellerId: result.sellerId, attributed: result.attributed });
  if ("refused" in result) {
    const { status, errorCode, message } = result.refused;
    const error = status === 409 ? appError({ type: errorCode, message }) : systemError({ type: "dependency_unavailable", message });
    return sendApiError(res, status, error, { errorCode });
  }
  return relay(res, result);
});
marketplaceRouter.get("/payout-wallet", forward(sessionActor, "GET", () => "/api/publisher/payout-wallet"));
marketplaceRouter.put("/payout-wallet", requireRole("admin"), async (req, res) => {
  const chosen: unknown = req.body?.address;
  if (chosen !== undefined && typeof chosen !== "string") return badRequest(res, "address must be a Minima address", { field: "address" });
  if (!isMarketplaceConfigured()) {
    return sendApiError(res, 503, systemError({ type: "not_configured", message: "The marketplace is not configured on this installation" }), { errorCode: "marketplace_not_configured" });
  }
  const result = await setPayoutWallet(sessionActor(req), chosen?.trim() || undefined);
  if (!("refused" in result)) return relay(res, result);
  const { status, message, errorCode } = result.refused;
  return status === 400
    ? badRequest(res, message, { field: "address" })
    : sendApiError(res, status, systemError({ type: "dependency_unavailable", message }), { errorCode });
});

marketplaceRouter.get(
  "/catalogue",
  // Only the catalogue's own filters are passed on (several values of one filter allowed); every page is read.
  forwardList(sessionActor, (req) => {
    const query = new URLSearchParams();
    for (const key of ["q", "category", "type", "country", "format"]) {
      for (const value of ([] as unknown[]).concat(req.query[key] ?? [])) if (typeof value === "string" && value) query.append(key, value);
    }
    const search = query.toString();
    return `/api/catalogue${search ? `?${search}` : ""}`;
  })
);
marketplaceRouter.get("/catalogue/:id", forward(sessionActor, "GET", (req) => `/api/catalogue/${id(req.params.id)}`));

// Funded data quests (#1380): open quests, the publisher's own requests for slots, and the publisher's actions on a
// slot (ask for one with a source, say collection has started, open a dispute). Only the fields each needs are sent.
marketplaceRouter.param("slot", (_req, res, next, value: string) => (/^[1-9]\d{0,2}$/.test(value) ? next() : badRequest(res, "Invalid slot", { field: "slot" })));
marketplaceRouter.get("/quests", forwardList(sessionActor, () => "/api/quests"));
marketplaceRouter.get("/quests/claims/mine", forwardList(sessionActor, () => "/api/quests/claims/mine"));
marketplaceRouter.get("/quests/:id", forward(sessionActor, "GET", (req) => `/api/quests/${id(req.params.id)}`));
marketplaceRouter.post(
  "/quests/:id/claims",
  requireRole("admin"),
  forward(sessionActor, "POST", (req) => `/api/quests/${id(req.params.id)}/claims`, (req) => ({ sourceId: req.body?.sourceId, idempotencyKey: req.body?.idempotencyKey }))
);
marketplaceRouter.post(
  "/quests/:id/slots/:slot/collection",
  requireRole("admin"),
  forward(sessionActor, "POST", (req) => `/api/quests/${id(req.params.id)}/slots/${req.params.slot}/collection`)
);
// ADR 0046 step 6, A20: a file listing's data file, kept here and served by the publisher that ships with Edge Studio.
// It is never uploaded: Edge Studio attaches the newest reading of the listing's source confirmed on chain.
marketplaceRouter.get("/publisher/listing-files", (_req, res) => res.json(readListingFiles()));
marketplaceRouter.post("/publisher/listings/:id/file", requireRole("admin"), fileOperationRateLimiter, async (req, res, next) => {
  try {
    const outcome = await attachNewestStampedReading(req.params.id);
    if (outcome.status === 201) return res.status(201).json(outcome.body);
    return sendApiError(res, outcome.status, appError({ type: "invalid_listing_file", message: outcome.error }), { errorCode: outcome.errorCode });
  } catch (error) {
    next(error);
  }
});

// The publisher's delivery for a slot: the uploaded file is fingerprinted, counted per device, signed by this node
// and submitted (questDelivery.service.ts). The answer includes the delivery service's file entry for it.
marketplaceRouter.post("/quests/:id/slots/:slot/deliveries", requireRole("admin"), fileOperationRateLimiter, upload.single("file"), async (req, res, next) => {
  const uploaded = req.file;
  try {
    if (!uploaded) return badRequest(res, "A delivery file is required", { field: "file" });
    if (typeof req.body?.sourceId !== "string" || !req.body.sourceId) return badRequest(res, "sourceId is required", { field: "sourceId" });
    if (!isMarketplaceConfigured()) {
      return sendApiError(res, 503, systemError({ type: "not_configured", message: "The marketplace is not configured on this installation" }), { errorCode: "marketplace_not_configured" });
    }
    const outcome = await submitQuestDelivery(
      { questId: req.params.id, slot: Number(req.params.slot), sourceId: req.body.sourceId, fileName: uploaded.originalname, bytes: fs.readFileSync(uploaded.path) },
      sessionActor(req)
    );
    if (outcome.status === "relay") return relay(res, outcome.result);
    if (outcome.status === 201) return res.status(201).json(outcome.body);
    return sendApiError(res, outcome.status, appError({ type: outcome.status === 422 ? "invalid_delivery" : "node_unavailable", message: outcome.error }), {
      errorCode: outcome.status === 422 ? "marketplace_invalid_delivery" : "marketplace_node_unavailable",
    });
  } catch (error) {
    next(error); // a disk error (no space, no permission) answers 500 instead of hanging the request
  } finally {
    if (uploaded) fs.rmSync(uploaded.path, { force: true }); // the upload's temporary copy
  }
});
marketplaceRouter.post(
  "/quests/:id/slots/:slot/disputes",
  requireRole("admin"),
  forward(sessionActor, "POST", (req) => `/api/quests/${id(req.params.id)}/slots/${req.params.slot}/disputes`, (req) => ({ reason: req.body?.reason }))
);

// Token-authenticated like the device webhooks, so rate-limited like them.
// Stream reads (GET) are polled often and limited on their own, so they can never use up the heartbeats' limit.
marketplaceDeliveryRouter.use((req, res, next) => (req.method === "GET" ? deliveryReadRateLimiter(req, res, next) : webhookRateLimiter(req, res, next)));
marketplaceDeliveryRouter.use((req, res, next) => (isDeliveryAuthorized(req.headers.authorization) ? next() : unauthorized(res)));

// ADR 0046: the publisher that ships with Edge Studio reads what to serve, and its relay credential, from here.
marketplaceDeliveryRouter.get("/publisher-config", async (_req, res) => {
  // Not connected: the publisher runs idle (ADR 0049) and asks again every minute.
  if (!isMarketplaceConfigured()) return res.json(IDLE_PUBLISHER_CONFIG);
  try {
    return res.json(await getPublisherConfig());
  } catch {
    return res.status(503).json({ error: "marketplace_unavailable" }); // the publisher keeps its last configuration
  }
});

// FR-17 live streams: the delivery service polls a source's new readings (in recorded order) and delivers them to
// subscribed buyers in batches. Only a source of this installation; the delivery secret is required (above).
marketplaceDeliveryRouter.get("/sources/:id/reads", (req, res) => {
  const source = getDataSource(req.params.id);
  // Output targets are not data, and a camera's reading is only its local file's metadata: neither is a stream.
  if (!source || source.type.endsWith("-output") || source.type === "pi-camera") return res.status(404).json({ error: "not_found" });
  const after = typeof req.query.after === "string" ? req.query.after : undefined;
  return res.json(listSourceReadingsAfter(req.params.id, after));
});

// Where buyers are sent is the owner's decision, so the address change is made as owner.
marketplaceDeliveryRouter.put(
  "/sources/:id/address",
  (req, res, next) => (req.body?.address === null || typeof req.body?.address === "string" ? next() : badRequest(res, "address must be an https origin or null", { field: "address" })),
  forward(() => ({ userId: SYSTEM_USER_ID, role: "owner" }), "PUT", (req) => `/api/integration/sources/${id(req.params.id)}/delivery`, (req) => ({ address: req.body.address }))
);

marketplaceDeliveryRouter.post(
  "/sources/:id/heartbeat",
  forward(() => ({ userId: SYSTEM_USER_ID, role: "publisher" }), "POST", (req) => `/api/integration/sources/${id(req.params.id)}/heartbeat`, (req) => ({
    lastDataAt: req.body?.lastDataAt,
    intervalSeconds: req.body?.intervalSeconds,
    files: listingIdsWithDataFile(), // A19: file listings without a file here show offline in the catalogue
  }))
);
