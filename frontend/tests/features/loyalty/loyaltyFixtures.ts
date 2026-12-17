import type { LoyaltySummary } from "../../../src/features/loyalty/loyaltyTypes";

export function loyaltySummary(overrides: Partial<LoyaltySummary> = {}): LoyaltySummary {
  return {
    hasAccount: true,
    balance: { available: 12480, pending: 340, held: 0 },
    frozen: false,
    nextExpiry: { lp: 320, at: "2027-11-04T10:00:00.000Z" },
    expiringSoon: null,
    device: { earning: true, share: 1, tenureDays: 143, tenureMultiplier: 1.2, earningDeviceName: null },
    rules: {
      baseLp: 20,
      multiplierTable: [
        { slots: 144, multiplier: 1 },
        { slots: 231, multiplier: 1.3 },
      ],
      tenure: { maxBonus: 0.4, capDays: 365, graceMissedDays: 3, decayPerMissedDay: 2 },
      welcome: { immediateLp: 100, pendingLp: 400, validDaysRequired: 14, windowDays: 30 },
      expiryMonths: 12,
      inactivityExpiryDays: 180,
    },
    ...overrides,
  };
}
