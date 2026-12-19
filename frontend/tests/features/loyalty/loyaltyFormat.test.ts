import { describe, expect, it } from "vitest";
import {
  axisSteps,
  dashboardStatusLine,
  formatCountdown,
  formatLp,
  formatUtc,
  historyLabel,
  loadFailureKind,
  nextUptimeStep,
} from "../../../src/features/loyalty/loyaltyFormat";
import type { LoyaltySummary } from "../../../src/features/loyalty/loyaltyTypes";

const TABLE = [
  { slots: 144, multiplier: 1 },
  { slots: 159, multiplier: 1.05 },
  { slots: 231, multiplier: 1.3 },
  { slots: 286, multiplier: 1.5 },
];

function summary(overrides: Partial<LoyaltySummary> = {}): LoyaltySummary {
  return {
    hasAccount: true,
    balance: { available: 12480, pending: 0, held: 0 },
    frozen: false,
    nextExpiry: null,
    expiringSoon: null,
    device: { earning: true, share: 1, tenureDays: 143, tenureMultiplier: 1.2, earningDeviceName: null },
    rules: {
      baseLp: 20,
      multiplierTable: TABLE,
      tenure: { maxBonus: 0.4, capDays: 365, graceMissedDays: 3, decayPerMissedDay: 2 },
      welcome: { immediateLp: 100, pendingLp: 400, validDaysRequired: 14, windowDays: 30 },
      expiryMonths: 12,
      inactivityExpiryDays: 180,
    },
    ...overrides,
  };
}

describe("formatting", () => {
  it("groups LP with a non-breaking space and a real minus sign", () => {
    expect(formatLp(12480)).toBe("12,480 LP");
    expect(formatLp(-1250)).toBe("−1,250 LP");
  });

  it("shows times in UTC", () => {
    expect(formatUtc("2026-12-21T14:05:00Z")).toBe("21 Dec 2026, 14:05 UTC");
  });

  it("counts down in hours and minutes", () => {
    expect(formatCountdown("2026-12-18T00:00:00.000Z", Date.parse("2026-12-17T17:18:00Z"))).toBe("6 h 42 min");
    expect(formatCountdown("2026-12-18T00:00:00.000Z", Date.parse("2026-12-17T23:59:30Z"))).toBe("0 h 0 min");
  });
});

describe("dashboardStatusLine", () => {
  it("shows the first case that applies, in the ticket's order", () => {
    const expiring = { lp: 320, at: "2027-01-04T10:00:00.000Z" };
    expect(dashboardStatusLine(summary({ frozen: true, expiringSoon: expiring }))).toEqual({ text: "Frozen. You cannot spend now", tone: "error" });
    expect(dashboardStatusLine(summary({ balance: { available: 100, pending: 0, held: 5000 }, expiringSoon: expiring }))).toEqual({
      text: "5,000 LP held for review",
      tone: "neutral",
    });
    expect(dashboardStatusLine(summary({ expiringSoon: expiring }))).toEqual({ text: "320 LP expires 4 Jan 2027", tone: "warning" });
    expect(
      dashboardStatusLine(summary({ device: { earning: false, share: 0, tenureDays: 0, tenureMultiplier: 1, earningDeviceName: "Studio-PC" } })),
    ).toEqual({ text: "Studio-PC earns, not this device", tone: "neutral" });
    expect(dashboardStatusLine(summary({ balance: { available: 100, pending: 340, held: 0 } }))).toEqual({ text: "340 LP pending", tone: "neutral" });
    expect(dashboardStatusLine(summary({ balance: { available: 0, pending: 0, held: 0 } }))).toEqual({ text: "See how to earn", tone: "link" });
    expect(dashboardStatusLine(summary())).toEqual({ text: "Available to spend", tone: "neutral" });
  });
});

describe("nextUptimeStep", () => {
  it("gives the next step above today's uptime with its LP for this device", () => {
    // 72% of 288 = 207 slots; next step 231 slots (80%), 20 × 1.3 × 1.2 × 1 = 31.2 → 31 LP
    expect(nextUptimeStep(207, summary())).toEqual({ uptimePct: 80, lp: 31 });
  });

  it("gives the first step below half a day", () => {
    expect(nextUptimeStep(10, summary())).toEqual({ uptimePct: 50, lp: 24 });
  });

  it("has no next step at the top, or for a device that does not earn", () => {
    expect(nextUptimeStep(286, summary())).toBeNull();
    expect(nextUptimeStep(10, summary({ device: { earning: false, share: 0, tenureDays: 0, tenureMultiplier: 1, earningDeviceName: "X" } }))).toBeNull();
  });
});

describe("axisSteps", () => {
  it("starts at 0 with four to six round steps", () => {
    expect(axisSteps(0)).toEqual([0, 5, 10, 15, 20]);
    expect(axisSteps(37)).toEqual([0, 10, 20, 30, 40]);
    expect(axisSteps(520)).toEqual([0, 200, 400, 600]);
    const steps = axisSteps(1234);
    expect(steps[0]).toBe(0);
    expect(steps.length).toBeGreaterThanOrEqual(4);
    expect(steps.length).toBeLessThanOrEqual(6);
    expect(steps[steps.length - 1]).toBeGreaterThanOrEqual(1234);
  });
});

describe("loadFailureKind", () => {
  const failure = (status: number | undefined, errorCode?: string) => Object.assign(new Error("x"), { status, errorCode });

  it("tells not switched on, not connected and unavailable apart", () => {
    expect(loadFailureKind(failure(404, "loyalty_not_enabled"))).toBe("not_enabled");
    expect(loadFailureKind(failure(409, "integritas_not_connected"))).toBe("connect_required");
    expect(loadFailureKind(failure(503, "integritas_unavailable"))).toBe("unavailable");
    expect(loadFailureKind(new TypeError("Failed to fetch"))).toBe("unavailable");
  });

  it("treats any other 4xx as not switched on", () => {
    expect(loadFailureKind(failure(404))).toBe("not_enabled");
    expect(loadFailureKind(failure(501))).toBe("not_enabled");
  });
});

describe("historyLabel", () => {
  it("names each kind with its status", () => {
    expect(historyLabel({ kind: "earned", source: "uptime", state: "pending", lp: 20 })).toEqual({ what: "Uptime", status: "Pending" });
    expect(historyLabel({ kind: "reversed", source: "sale", state: "vested", lp: -20 })).toEqual({ what: "Sales taken back", status: "Taken back" });
    expect(historyLabel({ kind: "adjusted", source: null, state: "vested", lp: -5 })).toEqual({ what: "Adjustment", status: "Taken back" });
    expect(historyLabel({ kind: "returned", source: null, state: "vested", lp: 5000 })).toEqual({ what: "Returned", status: "Returned" });
  });
});
