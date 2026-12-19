// Display rules shared by every LP screen (LP-06 "Every LP screen"): grouped LP, real minus, UTC, no unknown numbers.
import type { ApiError } from "../../lib/api";
import type { LedgerState, LoadFailureKind, LoyaltyHistoryItem, LoyaltySummary, LpSource } from "./loyaltyTypes";

const SLOTS_PER_DAY = 288;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatLp(lp: number): string {
  return `${lp < 0 ? "\u2212" : ""}${Math.abs(lp).toLocaleString("en-US")}\u00a0LP`;
}

export function formatUtcDate(iso: string): string {
  const at = new Date(iso);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

export function formatUtc(iso: string): string {
  const at = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${formatUtcDate(iso)}, ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC`;
}

export function formatCountdown(untilIso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((Date.parse(untilIso) - nowMs) / 60_000));
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * Bottom-first stacking order and colours of the earned-LP graph, chosen so neighbours stay apart for colour-blind people.
 * `notOpen`: the source does not pay yet and is labelled "Not open yet" (FR-179).
 */
export const SOURCES: Array<{ source: LpSource; name: string; colour: string; rule: string; notOpen?: true }> = [
  { source: "uptime", name: "Uptime", colour: "#6d48dc", rule: "Each day this device is online at least half the day (UTC)." },
  { source: "port_forward", name: "Port forwarding", colour: "#0f9d8a", rule: "Each day other Minima nodes can reach this one." },
  { source: "referral", name: "Referrals", colour: "#e07a1f", rule: "A share of what the people you invite earn." },
  { source: "sale", name: "Sales", colour: "#a8285f", rule: "Each paid data sale on the Marketplace, by the amount paid, excluding tax." },
  { source: "listing", name: "Listings", colour: "#257de0", rule: "Each new file listing on the Marketplace with a stamped data file." },
  { source: "seller_milestone", name: "Seller milestone", colour: "#b98900", rule: "Once, when your paid sales from several buyers reach a milestone." },
  { source: "welcome", name: "Welcome bonus", colour: "#5a7a2a", rule: "Once, on your first daily report." },
];

const sourceName = (source: LpSource) => SOURCES.find((entry) => entry.source === source)!.name;

export type StatusLine = { text: string; tone: "neutral" | "warning" | "error" | "link" };

/** The line under the dashboard LP number: the first case that applies, in the ticket's order. */
export function dashboardStatusLine(summary: LoyaltySummary): StatusLine {
  const { balance, device } = summary;
  if (summary.frozen) return { text: "Frozen. You cannot spend now", tone: "error" };
  if (balance.held > 0) return { text: `${formatLp(balance.held)} held for review`, tone: "neutral" };
  if (summary.expiringSoon) return { text: `${formatLp(summary.expiringSoon.lp)} expires ${formatUtcDate(summary.expiringSoon.at)}`, tone: "warning" };
  if (device && !device.earning && device.earningDeviceName) return { text: `${device.earningDeviceName} earns, not this device`, tone: "neutral" };
  if (balance.pending > 0) return { text: `${formatLp(balance.pending)} pending`, tone: "neutral" };
  if (balance.available === 0) return { text: "See how to earn", tone: "link" };
  return { text: "Available to spend", tone: "neutral" };
}

/** The next uptime step above today's up slots, with the LP this device would earn there (FR-39). */
export function nextUptimeStep(upSlots: number, summary: LoyaltySummary): { uptimePct: number; lp: number } | null {
  const { device, rules } = summary;
  if (!device?.earning) return null;
  const step = [...rules.multiplierTable].sort((a, b) => a.slots - b.slots).find((candidate) => candidate.slots > upSlots);
  if (!step) return null;
  return {
    uptimePct: Math.round((step.slots / SLOTS_PER_DAY) * 100),
    lp: Math.round(rules.baseLp * step.multiplier * device.tenureMultiplier * device.share),
  };
}

/** Axis ticks from 0 in four to six round steps. */
export function axisSteps(max: number): number[] {
  const top = max > 0 ? max : 20;
  for (let magnitude = 1; ; magnitude *= 10) {
    for (const base of [1, 2, 5]) {
      const step = base * magnitude;
      if (Math.ceil(top / step) <= 5) {
        const count = Math.max(Math.ceil(top / step), 3);
        return Array.from({ length: count + 1 }, (_, i) => i * step);
      }
    }
  }
}

/** Which message a failed LP request shows; never a number (FR-169). */
export function loadFailureKind(error: unknown): LoadFailureKind {
  const { status, errorCode } = (error ?? {}) as ApiError;
  if (errorCode === "integritas_not_connected") return "connect_required";
  if (errorCode === "loyalty_not_enabled") return "not_enabled";
  if (typeof status === "number" && status >= 400 && status < 500) return "not_enabled";
  if (status === 501) return "not_enabled";
  return "unavailable";
}

const EARNED_STATUS: Record<LedgerState, string> = { vested: "Added", pending: "Pending", reversed: "Taken back", expired: "Expired", redeemed: "Spent" };

export function historyLabel(item: Pick<LoyaltyHistoryItem, "kind" | "source" | "state" | "lp">): { what: string; status: string } {
  const name = item.source ? sourceName(item.source) : "";
  switch (item.kind) {
    case "earned":
      return { what: name, status: EARNED_STATUS[item.state] };
    case "redeemed":
      return { what: "Redeemed", status: "Spent" };
    case "returned":
      return { what: "Returned", status: "Returned" };
    case "reversed":
      return { what: `${name} taken back`.trim(), status: "Taken back" };
    case "expired":
      return { what: `${name} expired`.trim(), status: "Expired" };
    case "adjusted":
      return { what: "Adjustment", status: item.lp < 0 ? "Taken back" : "Added" };
  }
}
