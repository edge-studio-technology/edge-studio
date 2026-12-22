import type { LoyaltyReferralPage, LoyaltySummary, Redemption, RedemptionOptions } from "../../../src/features/loyalty/loyaltyTypes";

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

export function referralPage(overrides: Partial<LoyaltyReferralPage> = {}): LoyaltyReferralPage {
  return {
    code: "ABCD2345",
    shareUrl: "https://integritas.example/register?lpref=ABCD2345",
    sharePct: 15,
    shareDays: 90,
    monthlyCapLp: 8000,
    bonusLp: 200,
    maxPeople: 30,
    peopleCount: 3,
    codeWindowHours: 72,
    validPingDays: 30,
    totalEarnedLp: 1240,
    enterCode: { allowed: false, until: null },
    page: 1,
    pageSize: 20,
    total: 3,
    totalPages: 1,
    items: [
      { id: "r1", maskedEmail: "j***@g***.com", deleted: false, joinedAt: "2026-12-02T10:00:00.000Z", status: "pending", endReason: null, validDays: 14, neededDays: 30, earnedLp: 0, shareEndsAt: null },
      { id: "r2", maskedEmail: "a***@b***.uk", deleted: false, joinedAt: "2026-10-02T10:00:00.000Z", status: "earning", endReason: null, validDays: 30, neededDays: 30, earnedLp: 1040, shareEndsAt: "2027-02-03T10:00:00.000Z" },
      { id: "r3", maskedEmail: null, deleted: true, joinedAt: "2026-07-01T10:00:00.000Z", status: "ended", endReason: "not_qualified", validDays: 12, neededDays: 30, earnedLp: 200, shareEndsAt: null },
    ],
    ...overrides,
  };
}

export const PAYOUT_WALLET = "MxG0858YMHSZYFKCPP5JA9W88J14GQEANFC9DGSGWQMCHCMYKP4Q1N904F9EDWG";

/** The Integritas options answer (integritas-website `getRedemptionOptions`, 08b) plus this node's `walletOnThisDevice`. */
export function redemptionOptions(overrides: Partial<RedemptionOptions> = {}): RedemptionOptions {
  return {
    open: true,
    packs: [
      { lp: 1000, usd: 1, state: "available" },
      { lp: 5000, usd: 10, state: "available" },
      { lp: 10000, usd: 22, state: "not_enough_lp" },
      { lp: 25000, usd: 60, state: "not_enough_lp" },
    ],
    blockers: [],
    review: false,
    stockReturnsAt: null,
    stockEmail: false,
    walletAddress: PAYOUT_WALLET,
    declarationNeeded: false,
    nextPayoutRunAt: "2026-12-20T02:00:00.000Z",
    walletOnThisDevice: true,
    ...overrides,
  };
}

export function redemption(overrides: Partial<Redemption> = {}): Redemption {
  return {
    id: "6763a0f1c2b3d4e5f6a7b8c9",
    lp: 5000,
    minima: "3311",
    outputMinima: null,
    status: "queued",
    createdAt: "2026-12-19T10:00:00.000Z",
    paidAt: null,
    heldOver3Days: false,
    txId: null,
    inWallet: false,
    nextPayoutRunAt: "2026-12-20T02:00:00.000Z",
    ...overrides,
  };
}
