import { recordAuditEvent } from "../auth/audit.service.js";
import { readHostNetworkAddresses, type HostNetworkAddresses } from "../host-capabilities/hostCapabilities.service.js";
import {
  IntegritasConnectError,
  readLoyaltyPortForward,
  testLoyaltyPortForward,
  turnOffLoyaltyPortForward,
} from "../integritas-auth/integritas-auth-client.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";
import { deleteSetting, getSetting, saveSetting } from "../settings/settings.repository.js";

// Local half of the port-forward bonus (LP-15): Integritas owns the opt-in, the public IP and the probes; this device keeps
// only what Integritas cannot see — the LAN address the last passing test used, the host kind, and the owner's CGNAT confirmation.
const SETUP_ADDRESS_KEY = "loyalty.portForward.setupAddress";
const HOST_KIND_KEY = "loyalty.portForward.hostKind";
const ROUTER_MISMATCH_KEY = "loyalty.portForward.routerMismatch";

const STATES = ["not_set_up", "checking", "open", "lost", "not_possible"] as const;
export type PortForwardState = (typeof STATES)[number];
export type PortForwardHostKind = "home" | "server";

type UmsPortForward = {
  state: PortForwardState;
  port: number;
  publicAddress: string | null;
  bonusLp: number;
  today: { reachable: number; needed: number; total: number } | null;
  lastCheckAt: string | null;
  lostSince: string | null;
  days: Array<"earned" | "missed" | "none">;
  earnedLp: number;
};

export type PortForwardStatus = UmsPortForward &
  HostNetworkAddresses & { setupAddress: string | null; hostKind: PortForwardHostKind | null; addressChanged: boolean };

type Refusal = { refused: { status: number; errorCode: string; message: string } };
export type PortForwardResult<T> = { data: T } | Refusal;

const NOT_CONNECTED: Refusal = { refused: { status: 409, errorCode: "integritas_not_connected", message: "Connect this installation to Integritas to earn Loyalty Points." } };
const NOT_ENABLED: Refusal = { refused: { status: 404, errorCode: "loyalty_not_enabled", message: "Loyalty Points are not switched on yet." } };
const UNAVAILABLE: Refusal = { refused: { status: 503, errorCode: "integritas_unavailable", message: "Port forwarding could not be loaded. We'll try again." } };

/** Calls Integritas with this device's token, retrying once with a fresh token, and maps failures to the LP-06 screen states. */
async function withDeviceToken<T>(call: (accessToken: string) => Promise<unknown>, accept: (data: unknown) => data is T): Promise<PortForwardResult<T>> {
  for (const forceRefresh of [false, true]) {
    let access: Awaited<ReturnType<typeof getValidAccessToken>>;
    try {
      access = await getValidAccessToken(forceRefresh ? { forceRefresh } : undefined);
    } catch {
      return UNAVAILABLE;
    }
    if (!access.ok) return NOT_CONNECTED;
    try {
      const data = await call(access.accessToken);
      return accept(data) ? { data } : UNAVAILABLE;
    } catch (error) {
      if (!(error instanceof IntegritasConnectError)) return UNAVAILABLE;
      if (error.status === 401 && !forceRefresh) continue;
      if (error.status === 401) return NOT_CONNECTED;
      // A rule Integritas checks (test limit, refused endpoint) keeps its own message.
      if (error.code && [400, 409, 422, 429].includes(error.status)) {
        return { refused: { status: error.status, errorCode: `port_forward_${error.code}`, message: error.message } };
      }
      if ([403, 404, 501].includes(error.status)) return NOT_ENABLED;
      return UNAVAILABLE;
    }
  }
  return NOT_CONNECTED;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isState = (value: unknown): value is PortForwardState => STATES.includes(value as PortForwardState);
const isStatus = (data: unknown): data is UmsPortForward => isRecord(data) && isState(data.state) && Array.isArray(data.days);
const isTestResult = (data: unknown): data is { result: "open" | "closed"; state: PortForwardState } =>
  isRecord(data) && (data.result === "open" || data.result === "closed") && isState(data.state);
const isOff = (data: unknown): data is { state: "not_set_up" } => isRecord(data) && data.state === "not_set_up";

async function readLocalAddresses(): Promise<HostNetworkAddresses> {
  try {
    return await readHostNetworkAddresses();
  } catch {
    // No host agent (desktop, dev) or an older one: the page asks the owner to look the addresses up.
    return { localAddress: null, routerAddress: null };
  }
}

function storedHostKind(): PortForwardHostKind | null {
  const value = getSetting(HOST_KIND_KEY);
  return value === "home" || value === "server" ? value : null;
}

/** The port-forward status from Integritas plus this host's LAN addresses and the local setup facts. */
export async function readPortForward(): Promise<PortForwardResult<PortForwardStatus>> {
  const [result, addresses] = await Promise.all([withDeviceToken(readLoyaltyPortForward, isStatus), readLocalAddresses()]);
  if ("refused" in result) return result;
  const setupAddress = getSetting(SETUP_ADDRESS_KEY) || null;
  const routerMismatch = getSetting(ROUTER_MISMATCH_KEY) === "true";
  const status = result.data;
  return {
    data: {
      ...status,
      // The owner saw a router internet (WAN) address different from the public one: the provider shares the address (CGNAT).
      state: routerMismatch ? "not_possible" : status.state,
      ...addresses,
      setupAddress,
      hostKind: storedHostKind(),
      addressChanged: status.state !== "not_set_up" && Boolean(setupAddress && addresses.localAddress && addresses.localAddress !== setupAddress),
    },
  };
}

/** Opts in with the owner's consent and runs one test. A passing test records the LAN address the router rule points to. */
export async function testPortForward(hostKind: PortForwardHostKind, userId: string | null) {
  const [result, addresses] = await Promise.all([withDeviceToken((token) => testLoyaltyPortForward(token, hostKind), isTestResult), readLocalAddresses()]);
  if ("refused" in result) return result;
  recordAuditEvent("loyalty.port_forward.tested", { userId, detail: `${hostKind}: ${result.data.result}` });
  saveSetting(HOST_KIND_KEY, hostKind);
  if (result.data.result === "open") {
    if (addresses.localAddress) saveSetting(SETUP_ADDRESS_KEY, addresses.localAddress);
    deleteSetting(ROUTER_MISMATCH_KEY);
  }
  return result;
}

/** Opts out: Integritas stops probing and deletes the stored public IP; the local setup facts go with it. */
export async function turnOffPortForward(userId: string | null) {
  const result = await withDeviceToken(turnOffLoyaltyPortForward, isOff);
  if ("refused" in result) return result;
  for (const key of [SETUP_ADDRESS_KEY, HOST_KIND_KEY, ROUTER_MISMATCH_KEY]) deleteSetting(key);
  recordAuditEvent("loyalty.port_forward.turned_off", { userId });
  return result;
}

/** Records the owner's confirmation that the router's internet address differs from the public one (FR-135 "not possible"). */
export function setRouterMismatch(confirmed: boolean, userId: string | null) {
  if (confirmed) saveSetting(ROUTER_MISMATCH_KEY, "true");
  else deleteSetting(ROUTER_MISMATCH_KEY);
  recordAuditEvent(`loyalty.port_forward.router_mismatch.${confirmed ? "confirmed" : "cleared"}`, { userId });
}
