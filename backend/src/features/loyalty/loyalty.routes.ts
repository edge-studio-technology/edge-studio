import { Router } from "express";
import { badRequest, sendApiError } from "../../shared/api-error.js";
import { appError, systemError } from "../../shared/structured-error.js";
import { requireRole } from "../auth/auth.middleware.js";
import { bindLoyaltyWallet } from "./loyaltyWallet.service.js";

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
