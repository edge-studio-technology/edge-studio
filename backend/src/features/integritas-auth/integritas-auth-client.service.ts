import { env } from "../../config/env.js";
import { fetchJsonWithTimeout } from "../../shared/http.js";
import type {
  ActivationStatusInput,
  ActivationStatusResult,
  DeviceMeResult,
  RefreshTokenInput,
  RefreshTokenResult,
  StartActivationInput,
  StartActivationResult,
} from "./integritas-auth.types.js";
import { withoutTrailingSlashes } from "../../shared/format.js";

type ConnectSuccessBody<T> = {
  success: true;
  data: T;
};

type ConnectErrorBody = {
  success: false;
  message?: string;
  code?: string;
};

export class IntegritasConnectError extends Error {
  status: number;
  code?: string;
  /** The `blockers` list of a refusal that has one (LP-08 redemption quote and capture). */
  blockers?: unknown[];

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "IntegritasConnectError";
    this.status = status;
    this.code = code;
  }
}

function connectBaseUrl() {
  return withoutTrailingSlashes(env.integritasConnectBaseUrl);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

async function connectRequest<T>(input: {
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  accessToken?: string;
}): Promise<T> {
  const url = new URL(`${connectBaseUrl()}${input.path}`);
  if (input.query) {
    for (const [key, value] of Object.entries(input.query)) {
      url.searchParams.set(key, value);
    }
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (input.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (input.accessToken) {
    headers.Authorization = `Bearer ${input.accessToken}`;
  }

  let response: Response;
  let body: unknown;
  try {
    const result = await fetchJsonWithTimeout(
      url.toString(),
      {
        method: input.method,
        headers,
        body: input.body !== undefined ? JSON.stringify(input.body) : undefined,
      },
      env.integritasRequestTimeoutMs,
    );
    response = result.response;
    body = result.body;
  } catch (error) {
    const message =
      error instanceof Error && error.name === "AbortError"
        ? "Integritas Connect request timed out"
        : error instanceof Error
          ? error.message
          : "Integritas Connect request failed";
    throw new IntegritasConnectError(message, 502);
  }

  if (isRecord(body) && body.success === false) {
    const err = body as ConnectErrorBody;
    const error = new IntegritasConnectError(
      err.message?.trim() || "Integritas Connect request failed",
      response.status || 502,
      err.code,
    );
    if (Array.isArray(body.blockers)) error.blockers = body.blockers;
    throw error;
  }

  if (!response.ok) {
    throw new IntegritasConnectError(`Integritas Connect returned HTTP ${response.status}`, response.status);
  }

  if (!isRecord(body) || body.success !== true || !("data" in body)) {
    throw new IntegritasConnectError("Integritas Connect returned an unexpected response", response.status || 502);
  }

  return (body as ConnectSuccessBody<T>).data;
}

/** POST /api/device/start — no Connect auth. */
export async function startActivation(input: StartActivationInput): Promise<StartActivationResult> {
  const data = await connectRequest<StartActivationResult>({
    method: "POST",
    path: "/api/device/start",
    body: {
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      deviceType: input.deviceType,
    },
  });

  if (
    !readString(data?.activationId) ||
    !readString(data?.userCode) ||
    !readString(data?.verificationUrl) ||
    !readString(data?.expiresAt)
  ) {
    throw new IntegritasConnectError("Integritas Connect start response missing required fields", 502);
  }

  return {
    activationId: data.activationId,
    userCode: data.userCode,
    verificationUrl: data.verificationUrl,
    expiresAt: data.expiresAt,
    pollIntervalSeconds: readNumber(data.pollIntervalSeconds) ?? env.integritasDevicePollIntervalSeconds,
  };
}

/**
 * Poll the activation status for a given device.
 * @param input activation ID and device ID.
 * @returns activation status result with one-time tokens when approved.
 */
export async function getActivationStatus(input: ActivationStatusInput): Promise<ActivationStatusResult> {
  const data = await connectRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/device/status",
    query: {
      activationId: input.activationId,
      deviceId: input.deviceId,
    },
  });

  const status = readString(data.status);
  if (!status) {
    throw new IntegritasConnectError("Integritas Connect status response missing status", 502);
  }

  if (status === "pending") {
    const expiresAt = readString(data.expiresAt);
    if (!expiresAt) {
      throw new IntegritasConnectError("Integritas Connect pending status missing expiresAt", 502);
    }
    return { status: "pending", expiresAt };
  }

  if (status === "approved") {
    if (!isRecord(data.tokens) || !isRecord(data.device)) {
      throw new IntegritasConnectError("Integritas Connect approved status missing tokens or device", 502);
    }
    const accessToken = readString(data.tokens.accessToken);
    const refreshToken = readString(data.tokens.refreshToken);
    const expiresIn = readNumber(data.tokens.expiresIn);
    const tokenType = readString(data.tokens.tokenType) ?? "Bearer";
    const id = readString(data.device.id);
    const deviceId = readString(data.device.deviceId);
    const name = readString(data.device.name);
    if (!accessToken || !refreshToken || expiresIn === undefined || !id || !deviceId || !name) {
      throw new IntegritasConnectError("Integritas Connect approved status has incomplete token handoff", 502);
    }
    return {
      status: "approved",
      tokens: { accessToken, refreshToken, expiresIn, tokenType },
      device: { id, deviceId, name },
    };
  }

  if (status === "denied" || status === "expired" || status === "connected") {
    return { status };
  }

  throw new IntegritasConnectError(`Integritas Connect returned unknown activation status: ${status}`, 502);
}

/**
 * Get the me result for a given access token.
 * @param accessToken access token for the request.
 * @returns user, plan, usage, devices, apiKey, and edge.
 */
export async function getMe(accessToken: string): Promise<DeviceMeResult> {
  return connectRequest<DeviceMeResult>({
    method: "GET",
    path: "/api/me",
    accessToken,
  });
}

/**
 * Rotate the refresh token for a given device.
 * @param input refresh token and device ID.
 * @returns new access token, refresh token, and expires in.
 */
export async function refreshToken(input: RefreshTokenInput): Promise<RefreshTokenResult> {
  const data = await connectRequest<RefreshTokenResult>({
    method: "POST",
    path: "/api/token/refresh",
    body: {
      refreshToken: input.refreshToken,
      deviceId: input.deviceId,
    },
  });

  const accessToken = readString(data?.accessToken);
  const newRefreshToken = readString(data?.refreshToken);
  const expiresIn = readNumber(data?.expiresIn);
  const tokenType = readString(data?.tokenType) ?? "Bearer";
  if (!accessToken || !newRefreshToken || expiresIn === undefined) {
    throw new IntegritasConnectError("Integritas Connect refresh response missing tokens", 502);
  }

  return { accessToken, refreshToken: newRefreshToken, expiresIn, tokenType };
}

export const integritasConnectClient = {
  startActivation,
  getActivationStatus,
  getMe,
  refreshToken,
};

/**
 * POST /api/loyalty/identities/link — hands Integritas a Marketplace-signed loyalty link token, so the
 * Marketplace seller of this installation is linked to the Integritas user this device belongs to.
 * @param accessToken this device's Connect access token.
 * @param linkToken the token the Marketplace's `POST /api/publisher/loyalty-link` issues for a challenge signed by this node.
 * @returns the linked seller id and how many earlier Marketplace facts were attributed.
 */
export async function linkLoyaltySeller(accessToken: string, linkToken: string): Promise<{ marketplaceSellerId: string; attributed: number }> {
  return connectRequest<{ marketplaceSellerId: string; attributed: number }>({
    method: "POST",
    path: "/api/loyalty/identities/link",
    body: { token: linkToken },
    accessToken,
  });
}

/** POST /api/loyalty/wallet/challenge — a one-time text this device signs to prove it controls a wallet. */
export async function requestLoyaltyWalletChallenge(accessToken: string): Promise<{ challenge: string; expiresAt: string }> {
  return connectRequest<{ challenge: string; expiresAt: string }>({ method: "POST", path: "/api/loyalty/wallet/challenge", body: {}, accessToken });
}

/**
 * POST /api/loyalty/wallet — the signed challenge proving this device controls the wallet.
 * @returns `bound` for the first wallet, `unchanged`, or `pending_confirmation` when a different wallet awaits website confirmation.
 */
export async function linkLoyaltyWallet(
  accessToken: string,
  proof: { challenge: string; address: string; publicKey: string; signature: string },
): Promise<{ status: "bound" | "unchanged" | "pending_confirmation"; address: string }> {
  return connectRequest<{ status: "bound" | "unchanged" | "pending_confirmation"; address: string }>({
    method: "POST",
    path: "/api/loyalty/wallet",
    body: proof,
    accessToken,
  });
}

/** POST /api/loyalty/checkin — witness check-in; returns server time, the next challenge and the day's report nonce. */
export async function loyaltyCheckin(
  accessToken: string,
  challenge?: string,
  hardwareId?: string,
): Promise<{ serverTime: string; day: string; challenge: string; nonce: string }> {
  return connectRequest<{ serverTime: string; day: string; challenge: string; nonce: string }>({
    method: "POST",
    path: "/api/loyalty/checkin",
    body: { ...(challenge === undefined ? {} : { challenge }), ...(hardwareId === undefined ? {} : { hardwareId }) },
    accessToken,
  });
}

/** GET /api/loyalty/config — the active loyalty config; only its version is read here. */
export async function getLoyaltyConfigVersion(accessToken: string): Promise<number> {
  const config = await connectRequest<{ ver: number }>({ method: "GET", path: "/api/loyalty/config", accessToken });
  return config.ver;
}

/** POST /api/loyalty/report — one daily uptime report, sent exactly as built. */
export async function submitLoyaltyReport(accessToken: string, report: unknown): Promise<unknown> {
  return connectRequest<unknown>({ method: "POST", path: "/api/loyalty/report", body: report, accessToken });
}

/** GET /api/loyalty/summary, /earnings, /history, /referral or /wallet — this device owner's own Loyalty Points, passed through for display. */
export async function readLoyaltyResource(accessToken: string, resource: "summary" | "earnings" | "history" | "referral" | "wallet", query: URLSearchParams): Promise<unknown> {
  const search = query.toString();
  return connectRequest<unknown>({ method: "GET", path: `/api/loyalty/${resource}${search ? `?${search}` : ""}`, accessToken });
}

/** /api/loyalty/redemptions/* — LP-08 redemption options, list, quote, capture, cancel, declaration and stock email, passed through. */
export async function requestLoyaltyRedemption(accessToken: string, input: { method: "GET" | "POST"; path: string; body?: unknown }): Promise<unknown> {
  return connectRequest<unknown>({ method: input.method, path: `/api/loyalty/redemptions${input.path}`, body: input.body, accessToken });
}

/** POST /api/loyalty/referral/bind — binds the LP invite code of the person who invited this device's owner (LP-11). */
export async function bindLoyaltyReferralCode(accessToken: string, code: string): Promise<{ applied: true }> {
  return connectRequest<{ applied: true }>({ method: "POST", path: "/api/loyalty/referral/bind", body: { code }, accessToken });
}

/** GET /api/loyalty/port-forward — this device's port-forward bonus status (LP-15). */
export async function readLoyaltyPortForward(accessToken: string): Promise<unknown> {
  return connectRequest<unknown>({ method: "GET", path: "/api/loyalty/port-forward", accessToken });
}

/** POST /api/loyalty/port-forward/test — opt in with consent and probe the port once; Integritas takes the public IP from the request. */
export async function testLoyaltyPortForward(accessToken: string, hostKind: "home" | "server"): Promise<unknown> {
  return connectRequest<unknown>({ method: "POST", path: "/api/loyalty/port-forward/test", body: { agreed: true, hostKind }, accessToken });
}

/** POST /api/loyalty/port-forward/off — opt out; Integritas stops probing and deletes the stored public IP. */
export async function turnOffLoyaltyPortForward(accessToken: string): Promise<unknown> {
  return connectRequest<unknown>({ method: "POST", path: "/api/loyalty/port-forward/off", body: {}, accessToken });
}
