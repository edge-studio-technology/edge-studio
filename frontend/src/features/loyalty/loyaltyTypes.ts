// Shapes of the Loyalty Points routes (LP-06). LP values are whole numbers; times are ISO UTC.
export type LpSource = "uptime" | "port_forward" | "listing" | "sale" | "referral" | "welcome" | "seller_milestone";
export type LedgerState = "pending" | "vested" | "redeemed" | "expired" | "reversed";
export type EarningsRange = "7d" | "30d" | "90d" | "12m";

export type LoyaltySummary = {
  hasAccount: boolean;
  balance: { available: number; pending: number; held: number };
  frozen: boolean;
  nextExpiry: { lp: number; at: string } | null;
  expiringSoon: { lp: number; at: string } | null;
  device: { earning: boolean; share: number; tenureDays: number; tenureMultiplier: number; earningDeviceName: string | null } | null;
  rules: {
    baseLp: number;
    multiplierTable: Array<{ slots: number; multiplier: number }>;
    tenure: { maxBonus: number; capDays: number; graceMissedDays: number; decayPerMissedDay: number };
    welcome: { immediateLp: number; pendingLp: number; validDaysRequired: number; windowDays: number };
    expiryMonths: number;
    inactivityExpiryDays: number;
  };
};

export type LoyaltyEarnings = {
  range: EarningsRange;
  unit: "day" | "week" | "month";
  buckets: Array<{ start: string; bySource: Partial<Record<LpSource, number>> }>;
  totals: Partial<Record<LpSource, number>>;
};

export type LoyaltyHistoryItem = {
  id: string;
  at: string;
  kind: "earned" | "redeemed" | "returned" | "adjusted" | "reversed" | "expired";
  source: LpSource | null;
  lp: number;
  state: LedgerState;
  multipliers: Record<string, unknown>;
};

export type LoyaltyHistoryPage = { items: LoyaltyHistoryItem[]; page: number; pageSize: number; total: number; totalPages: number };

export type LoyaltyToday = { day: string; upSlots: number; slotsSoFar: number; uptimePct: number; dayEndsAt: string };

export type LoadFailureKind = "not_enabled" | "connect_required" | "unavailable";

// GET /api/loyalty/referral (LP-11). Numbers come from the Integritas config; the server masks every email.
export type LoyaltyReferralRow = {
  id: string;
  maskedEmail: string | null;
  deleted: boolean;
  joinedAt: string;
  status: "pending" | "earning" | "ended";
  endReason: "share_ended" | "not_qualified" | null;
  validDays: number;
  neededDays: number;
  earnedLp: number;
  shareEndsAt: string | null;
};

export type LoyaltyReferralPage = {
  code: string;
  shareUrl: string;
  sharePct: number;
  shareDays: number;
  monthlyCapLp: number;
  bonusLp: number;
  maxPeople: number;
  peopleCount: number;
  codeWindowHours: number;
  validPingDays: number;
  totalEarnedLp: number;
  enterCode: { allowed: boolean; until: string | null };
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  items: LoyaltyReferralRow[];
};

// GET /api/loyalty/port-forward (LP-15): the Integritas status plus this host's LAN addresses and local setup facts.
export type PortForwardState = "not_set_up" | "checking" | "open" | "lost" | "not_possible";
export type PortForwardHostKind = "home" | "server";
type PortForwardDay = "earned" | "missed" | "none";
export type PortForwardStatus = {
  state: PortForwardState;
  port: number;
  publicAddress: string | null;
  bonusLp: number;
  today: { reachable: number; needed: number; total: number } | null;
  lastCheckAt: string | null;
  lostSince: string | null;
  /** The 14 UTC days before today, oldest first; the last entry is yesterday. */
  days: PortForwardDay[];
  earnedLp: number;
  localAddress: string | null;
  routerAddress: string | null;
  setupAddress: string | null;
  hostKind: PortForwardHostKind | null;
  addressChanged: boolean;
};
export type PortForwardTestResult = { result: "open" | "closed"; state: PortForwardState };

/** GET /api/loyalty/wallet, passed through from Integritas (08j). A pending change wins over the 24-hour hold. */
export type LoyaltyWalletStatus = {
  state: "none" | "linked" | "pending" | "hold";
  address: string | null;
  pendingAddress: string | null;
  pendingExpiresAt: string | null;
  holdUntil: string | null;
  confirmUrl: string;
};

export type LoyaltyWalletBindResult = { status: "bound" | "unchanged" | "pending_confirmation"; address: string };

// LP-08 redemption, passed through from Integritas (08b, 08c); `walletOnThisDevice` is added by this node's backend.
export type RedemptionPackState = "available" | "not_enough_lp" | "over_monthly_limit" | "out_of_stock";
export type RedemptionBlocker = { code: string; until: string | null; have: number | null; need: number | null };
export type RedemptionOptions = {
  open: boolean;
  /** `usd` only while open (FR-170). */
  packs: Array<{ lp: number; usd?: number; state: RedemptionPackState }>;
  blockers: RedemptionBlocker[];
  review: boolean;
  stockReturnsAt: string | null;
  stockEmail: boolean;
  walletAddress: string | null;
  declarationNeeded: boolean;
  /** The 18+ and country wording a declaration must name; absent until Integritas sends it. */
  declarationWordingVer?: number;
  nextPayoutRunAt: string | null;
  /** True when the payout wallet is one of this node's own addresses; null when unknown or no wallet. */
  walletOnThisDevice: boolean | null;
};
export type RedemptionQuote = { quoteId: string; packLp: number; minima: string; expiresAt: string; review: boolean };
type RedemptionStatus = "held" | "queued" | "sending" | "paid" | "failed" | "cancelled" | "rejected";
export type Redemption = {
  id: string;
  lp: number;
  minima: string;
  outputMinima: string | null;
  status: RedemptionStatus;
  createdAt: string;
  paidAt: string | null;
  heldOver3Days: boolean;
  txId: string | null;
  /** Added by this node: a paid redemption's transaction is an incoming MINIMA row in Wallet history (LP-09 09g). */
  inWallet: boolean;
  nextPayoutRunAt: string | null;
};
export type RedemptionPage = { items: Redemption[]; nextCursor: string | null };
