// Texts of the redeem screens (#1547 "Building the screens", FR-171, FR-172, FR-184). Built from the options and
// redemptions Integritas answers; nothing here decides a rule.
import type { Tone } from "../../app/types";
import { compareDecimalStrings } from "../wallet/walletUtils";
import { formatLp, formatUtc, formatUtcDate } from "./loyaltyFormat";
import type { Redemption, RedemptionBlocker, RedemptionOptions, RedemptionPackState } from "./loyaltyTypes";

/** The wording version sent while Integritas's options do not name one yet. */
export const DECLARATION_WORDING_VER = 1;

const HELP = "If this was not you, tell us now: use Help & feedback.";

export function blockerMessage({ code, until, have, need }: RedemptionBlocker): { title: string; text: string } {
  switch (code) {
    case "email_unverified":
      return { title: "Verify your email to redeem", text: "Your Integritas account email is not verified yet." };
    case "ping_days":
      return have !== null && need !== null
        ? {
            title: `${need - have} more valid days to go`,
            text: `You need ${need} valid days before your first redemption. You have ${have}. A day is valid when this device is online for at least half of it.`,
          }
        : { title: "More valid days needed", text: "You need more valid days before your first redemption. A day is valid when this device is online for at least half of it." };
    case "no_wallet":
      return { title: "Link a wallet first", text: "MINIMA can only be sent to a wallet linked to your account. Link the wallet on this device under Payout wallet." };
    case "wallet_hold":
      return {
        title: until ? `Redeeming opens again ${formatUtc(until)}` : "Redeeming is paused after a wallet change",
        text: `You changed your payout wallet. For your safety, redeeming pauses for 24 hours after a change. ${HELP}`,
      };
    case "email_hold":
      return {
        title: until ? `Redeeming opens again ${formatUtc(until)}` : "Redeeming is paused after an email change",
        text: `Your account email changed. For your safety, redeeming pauses for 72 hours after a change. ${HELP}`,
      };
    case "weekly_limit":
      return { title: until ? `Your next redemption opens ${formatUtc(until)}` : "One redemption every 7 days", text: "You can redeem once every 7 days." };
    case "frozen":
      return {
        title: "Your Loyalty Points are frozen",
        text: "You keep your points and they do not expire while frozen, but you cannot spend them. Use Help & feedback to ask for a review.",
      };
    case "paused":
      return { title: "Redeeming is paused for everyone", text: "You keep earning. Your LP still has its usual expiry date. Check back later." };
    case "negative_balance":
      return { title: "Your balance is below zero", text: "LP you had already spent was taken back. New LP fills the gap first; then you can redeem." };
    case "declaration_needed":
      return { title: "Tell us where you live", text: "Before your first redemption, confirm that you are 18 or over and choose your country." };
    case "region":
      return { title: "Redeeming isn't offered in your country", text: "MINIMA can't be redeemed from your country. You keep your LP. Use Help & feedback if you think this is wrong." };
    case "region_check_unavailable":
      return { title: "Redeeming isn't possible right now", text: "We can't check countries right now. Check back later." };
    default:
      return { title: "Redeeming is on hold for now", text: "Check back later." };
  }
}

export function packLine(
  pack: { lp: number; state: RedemptionPackState },
  context: { open: boolean; blocked: boolean; stockReturnsAt: string | null; available: number },
): string {
  if (!context.open) return "Not open yet";
  switch (pack.state) {
    case "not_enough_lp":
      return `You need ${formatLp(Math.max(0, pack.lp - context.available))} more`;
    case "out_of_stock":
      return context.stockReturnsAt ? `Out of stock. Back on ${formatUtcDate(context.stockReturnsAt)}` : "Out of stock for now";
    case "over_monthly_limit":
      return "Over your monthly limit";
    default:
      return context.blocked ? "Not available right now" : "Available";
  }
}

/** FR-185: every pack the person has enough LP for is out of stock. */
export function everyAffordablePackGone(options: Pick<RedemptionOptions, "packs">): boolean {
  const affordable = options.packs.filter((pack) => pack.state === "available" || pack.state === "out_of_stock");
  return affordable.length > 0 && affordable.every((pack) => pack.state === "out_of_stock");
}

export function stockGoneText(stockReturnsAt: string | null): string {
  return stockReturnsAt
    ? `This month's packs are gone. Your LP stays in your balance. New packs come on ${formatUtcDate(stockReturnsAt)}, and sometimes sooner.`
    : "Packs are out of stock for now. Your LP stays in your balance.";
}

const STATUS: Record<Redemption["status"], { label: string; text: string; tone: Tone }> = {
  queued: { label: "Requested", text: "Goes out in the next payout run.", tone: "neutral" },
  sending: { label: "Sending", text: "Waiting for the network to confirm.", tone: "neutral" },
  paid: { label: "Paid", text: "Sent to your wallet.", tone: "good" },
  held: { label: "Under review", text: "An admin is checking it. Your LP is reserved.", tone: "warn" },
  failed: { label: "Not sent", text: "The payment failed. Your LP is back in your balance.", tone: "error" },
  cancelled: { label: "Cancelled", text: "Your LP is back in your balance.", tone: "neutral" },
  rejected: { label: "Not approved", text: "No MINIMA was sent. Use Help & feedback if you think this is wrong.", tone: "error" },
};

/** FR-172: never paid before it is confirmed; a held one never names the check that matched. */
export function redemptionStatus(redemption: Pick<Redemption, "status" | "heldOver3Days">): { label: string; text: string; tone: Tone } {
  if (redemption.status === "held" && redemption.heldOver3Days) {
    return { label: "Still under review", text: "Taking longer than 3 working days. The admins have been reminded.", tone: "warn" };
  }
  return STATUS[redemption.status] ?? { label: "Unknown", text: "Check back later.", tone: "neutral" };
}

/** MINIMA is exact decimal text: group the whole part, keep every decimal. */
export function formatMinima(minima: string): string {
  const [whole, fraction] = minima.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${grouped}${fraction ? `.${fraction}` : ""}\u00a0MINIMA`;
}

const DECIMAL = /^\d+(\.\d+)?$/;

/** LP-09 §8: the payout went out in one output with others to the same wallet, so the wallet shows the larger amount. */
export function combinedPaymentText({ minima, outputMinima }: Pick<Redemption, "minima" | "outputMinima">): string | null {
  if (outputMinima === null || !DECIMAL.test(outputMinima) || !DECIMAL.test(minima)) return null;
  return compareDecimalStrings(outputMinima, minima) > 0 ? `Paid as part of a combined payment of ${formatMinima(outputMinima)}.` : null;
}

// ISO 3166-1 alpha-2, as Integritas accepts them (integritas-website `redemptionDeclaration.ts`).
const ISO_COUNTRIES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG " +
  "CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL " +
  "GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA " +
  "LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP " +
  "NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV " +
  "SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

// #1558 §2: the sanctioned regions inside Ukraine are their own choices.
const UKRAINE_REGIONS = [
  { value: "UA-43", label: "Ukraine: Crimea" },
  { value: "UA-40", label: "Ukraine: Sevastopol" },
  { value: "UA-14", label: "Ukraine: Donetsk region" },
  { value: "UA-09", label: "Ukraine: Luhansk region" },
];

/** Every code a person may declare, named in English and sorted by name. */
export function declarationChoices(): Array<{ value: string; label: string }> {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const countries = ISO_COUNTRIES.map((code) => ({ value: code, label: names.of(code) ?? code }));
  return [...countries, ...UKRAINE_REGIONS].sort((a, b) => a.label.localeCompare(b.label, "en"));
}

const REFUSALS: Record<string, string> = {
  not_enough_lp: "You don't have enough LP for this pack.",
  over_monthly_limit: "This pack would take you over your monthly limit.",
  out_of_stock: "This pack has just run out of stock.",
  rate_changed: "The MINIMA rate changed. Get a new quote.",
  quote_used: "This quote was already used.",
  quote_not_found: "This quote was not found. Get a new quote.",
  idempotency_conflict: "This attempt belongs to another quote. Start again.",
  unknown_pack: "This pack is no longer offered.",
  not_open: "Redeeming isn't open yet.",
  programme_off: "Loyalty Points aren't switched on yet.",
  blocked: "Something blocks redeeming right now.",
  not_held: "It was already decided, so it can no longer be cancelled.",
  rate_limited: "Too many requests. Try again in a minute.",
};

/** Plain words for a refusal `errorCode` from the redemption routes (`redemption_<code>`); a blocker code reads as its title. */
export function refusalText(errorCode: string | undefined): string {
  const code = (errorCode ?? "").replace(/^redemption_/, "");
  return REFUSALS[code] ?? blockerMessage({ code, until: null, have: null, need: null }).title;
}
