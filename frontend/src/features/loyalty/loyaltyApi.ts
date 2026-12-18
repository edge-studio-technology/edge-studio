import { getJson, postJson } from "../../lib/api";
import type {
  EarningsRange,
  LoyaltyEarnings,
  LoyaltyHistoryPage,
  LoyaltyReferralPage,
  LoyaltySummary,
  LoyaltyToday,
  LoyaltyWalletBindResult,
  LoyaltyWalletStatus,
  PortForwardHostKind,
  PortForwardStatus,
  PortForwardTestResult,
} from "./loyaltyTypes";

export const getLoyaltySummary = () => getJson<LoyaltySummary>("/api/loyalty/summary");
export const getLoyaltyEarnings = (range: EarningsRange) => getJson<LoyaltyEarnings>(`/api/loyalty/earnings?range=${range}`);
export const getLoyaltyHistory = (page: number, pageSize: number) => getJson<LoyaltyHistoryPage>(`/api/loyalty/history?page=${page}&pageSize=${pageSize}`);
export const getLoyaltyToday = () => getJson<LoyaltyToday>("/api/loyalty/today");
export const linkLoyaltySeller = () => postJson<{ sellerId: string; attributed: number }>("/api/marketplace/loyalty-link", {});
export const getLoyaltyReferral = (page: number) => getJson<LoyaltyReferralPage>(`/api/loyalty/referral?page=${page}&pageSize=20`);
export const bindLoyaltyReferral = (code: string) => postJson<{ applied: true }>("/api/loyalty/referral/bind", { code });
export const getPortForward = () => getJson<PortForwardStatus>("/api/loyalty/port-forward");
export const testPortForward = (hostKind: PortForwardHostKind) => postJson<PortForwardTestResult>("/api/loyalty/port-forward/test", { agreed: true, hostKind });
export const turnOffPortForward = () => postJson<{ state: "not_set_up" }>("/api/loyalty/port-forward/off", {});
export const confirmRouterMismatch = () => postJson<PortForwardStatus>("/api/loyalty/port-forward/router-mismatch", { confirmed: true });
export const getLoyaltyWallet = () => getJson<LoyaltyWalletStatus>("/api/loyalty/wallet");
export const bindLoyaltyWallet = () => postJson<LoyaltyWalletBindResult>("/api/loyalty/wallet", {});
