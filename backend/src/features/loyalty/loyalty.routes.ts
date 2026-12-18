import { Router } from "express";
import { badRequest, sendApiError } from "../../shared/api-error.js";
import { appError, systemError } from "../../shared/structured-error.js";
import { requireRole } from "../auth/auth.middleware.js";
import { bindLoyaltyWallet } from "./loyaltyWallet.service.js";
import { readLoyaltyDisplay, type LoyaltyDisplayQuery, type LoyaltyDisplayResource } from "./loyaltyDisplay.service.js";
import { getHardwareIdConsent, setHardwareIdConsent } from "./loyaltyHardwareId.service.js";
import { getLoyaltyToday } from "./loyaltyUptime.service.js";
import { bindLoyaltyReferral } from "./loyaltyReferral.service.js";
import { readPortForward, setRouterMismatch, testPortForward, turnOffPortForward, type PortForwardResult } from "./loyaltyPortForward.service.js";

export const loyaltyRouter = Router();

// Binds the wallet Integritas pays loyalty rewards to, signed by this node. Owner only, like the marketplace wallet.
loyaltyRouter.post("/wallet", requireRole("admin"), async (req, res) => {
  const chosen: unknown = req.body?.address;
  if (chosen !== undefined && typeof chosen !== "string") return badRequest(res, "address must be a Minima address", { field: "address" });
  const result = await bindLoyaltyWallet(chosen || undefined);
  if ("bound" in result) return res.json({ status: result.status, address: result.address });
  const { status, errorCode, message } = result.refused;
  const error = status === 400 || status === 409 ? appError({ type: errorCode, message }) : systemError({ type: "dependency_unavailable", message });
  return sendApiError(res, status, error, { errorCode });
});

const RANGES = ["7d", "30d", "90d", "12m"] as const;
const PAGE_SIZES = [20, 50, 100];

async function sendLoyaltyDisplay(res: import("express").Response, resource: LoyaltyDisplayResource, query: LoyaltyDisplayQuery) {
  const result = await readLoyaltyDisplay(resource, query);
  if ("data" in result) return res.json(result.data);
  const { status, errorCode, message } = result.refused;
  const error = status === 503 ? systemError({ type: "dependency_unavailable", message }) : appError({ type: errorCode, message });
  return sendApiError(res, status, error, { errorCode });
}

// The owner's own Loyalty Points, read from Integritas with this device's token (LP-06). Any signed-in user may read them.
loyaltyRouter.get("/summary", (_req, res) => sendLoyaltyDisplay(res, "summary", {}));

// The payout wallet, a change waiting for confirmation on the Integritas website, and the 24-hour hold (08j).
loyaltyRouter.get("/wallet", (_req, res) => sendLoyaltyDisplay(res, "wallet", {}));

loyaltyRouter.get("/earnings", (req, res) => {
  const range = (req.query.range ?? "30d") as LoyaltyDisplayQuery["range"];
  if (!RANGES.includes(range as (typeof RANGES)[number])) return badRequest(res, "range must be 7d, 30d, 90d or 12m", { field: "range" });
  return sendLoyaltyDisplay(res, "earnings", { range });
});

loyaltyRouter.get("/history", (req, res) => {
  const page = Number(req.query.page ?? 1);
  const pageSize = Number(req.query.pageSize ?? 20);
  if (!Number.isInteger(page) || page < 1) return badRequest(res, "page must be a whole number from 1", { field: "page" });
  if (!PAGE_SIZES.includes(pageSize)) return badRequest(res, "pageSize must be 20, 50 or 100", { field: "pageSize" });
  return sendLoyaltyDisplay(res, "history", { page, pageSize });
});

// The owner's own invite code and the people who joined with it (LP-11). Any signed-in user may read it.
const REFERRAL_PAGE_SIZES = [20, 50];
loyaltyRouter.get("/referral", (req, res) => {
  const page = Number(req.query.page ?? 1);
  const pageSize = Number(req.query.pageSize ?? 20);
  if (!Number.isInteger(page) || page < 1) return badRequest(res, "page must be a whole number from 1", { field: "page" });
  if (!REFERRAL_PAGE_SIZES.includes(pageSize)) return badRequest(res, "pageSize must be 20 or 50", { field: "pageSize" });
  return sendLoyaltyDisplay(res, "referral", { page, pageSize });
});

// Binds the invite code of the person who invited this owner. Owner only, like the loyalty wallet; Integritas checks the rules.
loyaltyRouter.post("/referral/bind", requireRole("admin"), async (req, res) => {
  const raw: unknown = req.body?.code;
  const code = typeof raw === "string" ? raw.replace(/[\s-]/g, "").toUpperCase() : "";
  if (!code || code.length > 16) return badRequest(res, "code must be an invite code", { field: "code" });
  const result = await bindLoyaltyReferral(code);
  if ("applied" in result) return res.json({ applied: true });
  const { status, errorCode, message } = result.refused;
  const error = status === 503 ? systemError({ type: "dependency_unavailable", message }) : appError({ type: errorCode, message });
  return sendApiError(res, status, error, { errorCode });
});

// Today's uptime so far from this device's own sampler; Integritas only sees a day after it ends (FR-39).
loyaltyRouter.get("/today", (_req, res) => {
  const today = getLoyaltyToday();
  if (today) return res.json(today);
  return sendApiError(res, 404, appError({ type: "today_unknown", message: "Today's uptime is known once this device has checked in with Integritas." }), { errorCode: "today_unknown" });
});

// FR-148 opt-in: whether check-ins carry the host's MAC address. Reports the flag only; the address is never returned.
loyaltyRouter.get("/hardware-id", (_req, res) => res.json(getHardwareIdConsent()));

loyaltyRouter.post("/hardware-id", requireRole("admin"), (req, res) => {
  const enabled: unknown = req.body?.enabled;
  if (typeof enabled !== "boolean") return badRequest(res, "enabled must be true or false", { field: "enabled" });
  setHardwareIdConsent(enabled, req.user?.id ?? null);
  return res.json(getHardwareIdConsent());
});

function sendPortForward(res: import("express").Response, result: PortForwardResult<unknown>) {
  if ("data" in result) return res.json(result.data);
  const { status, errorCode, message } = result.refused;
  const error = status === 503 ? systemError({ type: "dependency_unavailable", message }) : appError({ type: errorCode, message });
  return sendApiError(res, status, error, { errorCode });
}

// LP-15 port-forward bonus: Integritas status plus this host's LAN addresses. Any signed-in user may read it.
loyaltyRouter.get("/port-forward", async (_req, res) => sendPortForward(res, await readPortForward()));

// Opt-in and one test (about 25 s). Needs the owner's consent to Integritas storing the public IP address.
loyaltyRouter.post("/port-forward/test", requireRole("admin"), async (req, res) => {
  if (req.body?.agreed !== true) return badRequest(res, "agreed must be true", { field: "agreed" });
  const hostKind: unknown = req.body?.hostKind;
  if (hostKind !== "home" && hostKind !== "server") return badRequest(res, "hostKind must be home or server", { field: "hostKind" });
  return sendPortForward(res, await testPortForward(hostKind, req.user?.id ?? null));
});

// Opt-out: stops the bonus and deletes the stored public IP address at Integritas.
loyaltyRouter.post("/port-forward/off", requireRole("admin"), async (req, res) => sendPortForward(res, await turnOffPortForward(req.user?.id ?? null)));

// The owner confirms the router's internet address differs from the public one, so the provider does not allow it.
loyaltyRouter.post("/port-forward/router-mismatch", requireRole("admin"), async (req, res) => {
  const confirmed: unknown = req.body?.confirmed;
  if (typeof confirmed !== "boolean") return badRequest(res, "confirmed must be true or false", { field: "confirmed" });
  setRouterMismatch(confirmed, req.user?.id ?? null);
  return sendPortForward(res, await readPortForward());
});
