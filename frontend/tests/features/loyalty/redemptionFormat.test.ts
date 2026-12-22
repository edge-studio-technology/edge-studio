import { describe, expect, it } from "vitest";
import {
  blockerMessage,
  combinedPaymentText,
  declarationChoices,
  everyAffordablePackGone,
  formatMinima,
  packLine,
  redemptionStatus,
  refusalText,
  stockGoneText,
} from "../../../src/features/loyalty/redemptionFormat";
import type { Redemption, RedemptionOptions } from "../../../src/features/loyalty/loyaltyTypes";

const blocker = (code: string, extra: Partial<{ until: string; have: number; need: number }> = {}) => ({ code, until: null, have: null, need: null, ...extra });
const redemption = (overrides: Partial<Redemption> = {}): Redemption => ({
  id: "r1",
  lp: 5000,
  minima: "3311",
  outputMinima: null,
  status: "queued",
  createdAt: "2026-12-19T10:00:00.000Z",
  paidAt: null,
  heldOver3Days: false,
  txId: null,
  inWallet: false,
  nextPayoutRunAt: null,
  ...overrides,
});

describe("blockerMessage (FR-171)", () => {
  it("shows ping-day progress from have and need (TC-FR171-01)", () => {
    expect(blockerMessage(blocker("ping_days", { have: 22, need: 30 }))).toEqual({
      title: "8 more valid days to go",
      text: "You need 30 valid days before your first redemption. You have 22. A day is valid when this device is online for at least half of it.",
    });
  });

  it("shows when a wallet hold ends (TC-FR171-02)", () => {
    expect(blockerMessage(blocker("wallet_hold", { until: "2026-12-20T09:05:00.000Z" })).title).toBe("Redeeming opens again 20 Dec 2026, 09:05 UTC");
    expect(blockerMessage(blocker("email_hold", { until: "2026-12-22T09:05:00.000Z" })).text).toMatch(/72 hours/);
    expect(blockerMessage(blocker("weekly_limit", { until: "2026-12-26T10:00:00.000Z" })).title).toBe("Your next redemption opens 26 Dec 2026, 10:00 UTC");
  });

  it("words every known code in plain words", () => {
    for (const code of ["email_unverified", "no_wallet", "frozen", "paused", "negative_balance", "declaration_needed", "region", "region_check_unavailable"]) {
      const message = blockerMessage(blocker(code));
      expect(message.title).not.toMatch(/_/);
      expect(message.title).not.toBe("Redeeming is on hold for now");
    }
  });

  it("falls back to a plain message for an unknown code, and for a hold with no end time", () => {
    expect(blockerMessage(blocker("something_new"))).toEqual({ title: "Redeeming is on hold for now", text: "Check back later." });
    expect(blockerMessage(blocker("wallet_hold")).title).toBe("Redeeming is paused after a wallet change");
    expect(blockerMessage(blocker("ping_days")).title).toBe("More valid days needed");
  });
});

describe("packLine", () => {
  const base = { open: true, blocked: false, stockReturnsAt: null, available: 6000 };
  it("says how much more LP is needed", () => {
    expect(packLine({ lp: 10000, state: "not_enough_lp" }, base)).toBe("You need 4,000 LP more");
  });

  it("builds the out-of-stock line from stockReturnsAt (TC-FR184-02)", () => {
    expect(packLine({ lp: 5000, state: "out_of_stock" }, base)).toBe("Out of stock for now");
    expect(packLine({ lp: 5000, state: "out_of_stock" }, { ...base, stockReturnsAt: "2027-01-01T00:00:00.000Z" })).toBe("Out of stock. Back on 1 Jan 2027");
  });

  it("says not open while closed and not available while a blocker applies", () => {
    expect(packLine({ lp: 1000, state: "available" }, { ...base, open: false })).toBe("Not open yet");
    expect(packLine({ lp: 1000, state: "available" }, { ...base, blocked: true })).toBe("Not available right now");
    expect(packLine({ lp: 1000, state: "available" }, base)).toBe("Available");
    expect(packLine({ lp: 25000, state: "over_monthly_limit" }, base)).toBe("Over your monthly limit");
  });
});

describe("stock texts (FR-184, FR-185)", () => {
  const options = (packs: RedemptionOptions["packs"]) => ({ packs }) as RedemptionOptions;
  it("knows when every pack the person can afford is gone", () => {
    expect(everyAffordablePackGone(options([{ lp: 1000, state: "out_of_stock" }, { lp: 5000, state: "not_enough_lp" }]))).toBe(true);
    expect(everyAffordablePackGone(options([{ lp: 1000, state: "available" }, { lp: 5000, state: "out_of_stock" }]))).toBe(false);
    expect(everyAffordablePackGone(options([{ lp: 1000, state: "not_enough_lp" }]))).toBe(false);
  });

  it("gives the return date only when known", () => {
    expect(stockGoneText("2027-01-01T00:00:00.000Z")).toBe("This month's packs are gone. Your LP stays in your balance. New packs come on 1 Jan 2027, and sometimes sooner.");
    expect(stockGoneText(null)).toBe("Packs are out of stock for now. Your LP stays in your balance.");
  });
});

describe("redemptionStatus (FR-172)", () => {
  it("never calls a sending redemption paid (TC-FR172-01)", () => {
    expect(redemptionStatus(redemption({ status: "sending" }))).toMatchObject({ label: "Sending", text: "Waiting for the network to confirm." });
  });

  it("says under review for a held one without naming any check (TC-FR172-02)", () => {
    expect(redemptionStatus(redemption({ status: "held" }))).toMatchObject({ label: "Under review", text: "An admin is checking it. Your LP is reserved." });
    expect(redemptionStatus(redemption({ status: "held", heldOver3Days: true })).label).toBe("Still under review");
  });

  it("labels every other status", () => {
    expect(redemptionStatus(redemption({ status: "queued" })).label).toBe("Requested");
    expect(redemptionStatus(redemption({ status: "paid" })).label).toBe("Paid");
    expect(redemptionStatus(redemption({ status: "failed" })).label).toBe("Not sent");
    expect(redemptionStatus(redemption({ status: "cancelled" })).label).toBe("Cancelled");
    expect(redemptionStatus(redemption({ status: "rejected" })).label).toBe("Not approved");
  });
});

describe("formatMinima", () => {
  it("groups the whole part and keeps the exact decimals", () => {
    expect(formatMinima("3311")).toBe("3,311 MINIMA");
    expect(formatMinima("1234567.125")).toBe("1,234,567.125 MINIMA");
  });
});

describe("declarationChoices (#1558)", () => {
  it("offers named ISO countries and the sanctioned Ukrainian regions as their own choices", () => {
    const choices = declarationChoices();
    expect(choices.find((choice) => choice.value === "SE")?.label).toBe("Sweden");
    expect(choices.find((choice) => choice.value === "UA-43")?.label).toBe("Ukraine: Crimea");
    expect(choices.length).toBeGreaterThan(240);
    expect(new Set(choices.map((choice) => choice.value)).size).toBe(choices.length);
  });
});

describe("refusalText", () => {
  it("words refusal codes and blocker codes, and falls back for unknown ones", () => {
    expect(refusalText("redemption_rate_changed")).toBe("The MINIMA rate changed. Get a new quote.");
    expect(refusalText("redemption_weekly_limit")).toBe("One redemption every 7 days");
    expect(refusalText("redemption_brand_new")).toBe("Redeeming is on hold for now");
    expect(refusalText(undefined)).toBe("Redeeming is on hold for now");
  });
});

describe("combinedPaymentText (LP-09 09g)", () => {
  it("names the combined payment only when the output is larger than the pack (TC-FR69-01)", () => {
    expect(combinedPaymentText({ minima: "3311", outputMinima: "4000.25" })).toBe(`Paid as part of a combined payment of ${formatMinima("4000.25")}.`);
    expect(combinedPaymentText({ minima: "3311", outputMinima: "3311.000" })).toBeNull();
    expect(combinedPaymentText({ minima: "3311.5", outputMinima: "3311.25" })).toBeNull();
    expect(combinedPaymentText({ minima: "999", outputMinima: "1000" })).not.toBeNull();
    expect(combinedPaymentText({ minima: "0.000000000000000000000000000001", outputMinima: "0.000000000000000000000000000002" })).not.toBeNull();
    expect(combinedPaymentText({ minima: "3311", outputMinima: null })).toBeNull();
    expect(combinedPaymentText({ minima: "3311", outputMinima: "lots" })).toBeNull();
  });
});
