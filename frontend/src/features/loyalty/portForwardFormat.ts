// Copy and ordering rules of the Port forwarding view (LP-15, FR-135).
import type { PortForwardHostKind, PortForwardState, PortForwardStatus } from "./loyaltyTypes";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

/** The bonus as the configured amount; a bonus configured to 0 is not shown as "+0 LP". */
export function bonusText(bonusLp: number): string {
  return bonusLp > 0 ? `+${bonusLp.toLocaleString("en-US")}\u00a0LP a day` : "Bonus not switched on yet";
}

export const STATE_LABELS: Record<PortForwardState, string> = {
  not_set_up: "Not set up",
  checking: "Checking",
  open: "Active",
  lost: "Lost today",
  not_possible: "Not possible on this network",
};

export type PortForwardStep = "check" | "router" | "rule" | "test";

/** Four steps at home; a rented server has no router to open. */
export function stepsFor(hostKind: PortForwardHostKind): Array<{ id: PortForwardStep; name: string }> {
  return [
    { id: "check", name: "Check" },
    ...(hostKind === "home" ? [{ id: "router" as const, name: "Open your router" }] : []),
    { id: "rule", name: "Add the rule" },
    { id: "test", name: "Test" },
  ];
}

/** Today's progress in words first: "65% of the way to +20 LP". */
export function todayInWords(today: PortForwardStatus["today"], bonusLp: number): string {
  if (!today || today.total === 0) return "No checks yet today.";
  const goal = bonusLp > 0 ? `+${bonusLp.toLocaleString("en-US")}\u00a0LP` : "a bonus day";
  if (today.reachable >= today.needed) return bonusLp > 0 ? `Today counts: ${goal}.` : "Today counts as a bonus day.";
  return `${Math.floor((today.reachable / today.needed) * 100)}% of the way to ${goal}`;
}

/** UTC dates of the days before today, oldest first, the last one yesterday. Today is shown on its own. */
export function dayLabels(count: number, nowMs: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(nowMs - (count - index) * DAY_MS);
    return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
  });
}

export type CauseAction = "show_rule" | "open_router" | "test_again" | "confirm_mismatch" | "open_node";
export type Cause = { title: string; text: string; action: CauseAction };

/** Why the port does not answer, most likely first, each with one action. */
export function closedCauses(hostKind: PortForwardHostKind, status: Pick<PortForwardStatus, "localAddress" | "publicAddress" | "port">): Cause[] {
  const port = status.port;
  if (hostKind === "server") {
    return [
      { title: "The server's firewall blocks the port", text: `Allow incoming TCP connections on port ${port}.`, action: "show_rule" },
      {
        title: "Your provider's firewall blocks the port",
        text: `Many hosting providers have their own firewall or security group. Allow TCP ${port} in its control panel, then test again.`,
        action: "test_again",
      },
      { title: "The Minima node is not running", text: "The node must be running to answer.", action: "open_node" },
    ];
  }
  const device = status.localAddress ? ` to ${status.localAddress}` : " to this device's address";
  return [
    { title: "The rule is not saved yet", text: "Many routers only use a rule after you press Save or Apply.", action: "open_router" },
    { title: "The rule points to another device", text: `The rule must forward port ${port}${device}.`, action: "show_rule" },
    { title: "The router needs a moment", text: "Some routers take a minute, or a restart, before a new rule works.", action: "test_again" },
    {
      title: "Your provider doesn't allow it",
      text: `Some providers share one internet address between customers. If your router's status page shows an internet (WAN) address other than ${status.publicAddress ?? "your public address"}, port forwarding can't work on this connection.`,
      action: "confirm_mismatch",
    },
  ];
}

export const PROVIDER_MESSAGE =
  "Hello, my connection seems to be behind carrier-grade NAT (CGNAT). Could you give it a public IPv4 address, so that I can open TCP port 9001 for incoming connections? Thank you.";

export const TURN_OFF_COPY = "Turning it off stops the bonus and deletes your stored IP address. Remove the rule from your router too.";
