import { getJson, postJson } from "../../lib/api";
import type { EarningsRange, LoyaltyEarnings, LoyaltyHistoryPage, LoyaltySummary, LoyaltyToday } from "./loyaltyTypes";

export const getLoyaltySummary = () => getJson<LoyaltySummary>("/api/loyalty/summary");
export const getLoyaltyEarnings = (range: EarningsRange) => getJson<LoyaltyEarnings>(`/api/loyalty/earnings?range=${range}`);
export const getLoyaltyHistory = (page: number, pageSize: number) => getJson<LoyaltyHistoryPage>(`/api/loyalty/history?page=${page}&pageSize=${pageSize}`);
export const getLoyaltyToday = () => getJson<LoyaltyToday>("/api/loyalty/today");
export const linkLoyaltySeller = () => postJson<{ sellerId: string; attributed: number }>("/api/marketplace/loyalty-link", {});
