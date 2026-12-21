import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoyaltyRedeemDialog } from "../../../src/features/loyalty/LoyaltyRedeemDialog";
import type { RedemptionOptions } from "../../../src/features/loyalty/loyaltyTypes";
import { PAYOUT_WALLET, redemption, redemptionOptions } from "./loyaltyFixtures";

const api = vi.hoisted(() => ({ declareRedemption: vi.fn(), quoteRedemption: vi.fn(), captureRedemption: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);

const QUOTE_ID = "6763a0f1c2b3d4e5f6a7b8c9";
const failure = (status: number, errorCode?: string, message = "refused", blockers?: unknown[]) =>
  Object.assign(new Error(message), { status, errorCode, details: { raw: { errorCode, blockers } } });
const quote = (overrides = {}) => ({ quoteId: QUOTE_ID, packLp: 1000, minima: "3311.5", expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), review: false, ...overrides });
const handlers = { onClose: vi.fn(), onChanged: vi.fn(), onCancelHeld: vi.fn() };

function renderDialog(options: RedemptionOptions = redemptionOptions(), available = 6000) {
  return render(
    <MemoryRouter>
      <LoyaltyRedeemDialog options={options} available={available} {...handlers} />
    </MemoryRouter>,
  );
}

async function reachConfirm() {
  await userEvent.click(screen.getByRole("button", { name: "See my quote" }));
  await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
  await screen.findByText("Before you redeem");
}

beforeEach(() => {
  for (const fn of [...Object.values(api), ...Object.values(handlers)]) fn.mockReset();
  api.quoteRedemption.mockImplementation(async () => quote());
});

afterEach(() => vi.useRealTimers());

describe("LoyaltyRedeemDialog", () => {
  it("chooses the first available pack and shows the wallet, payout run and weekly rule", () => {
    renderDialog();

    expect(screen.getByRole("radio", { name: /1,000\sLP for \$1 of MINIMA/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^10,000\sLP/ })).toBeDisabled();
    expect(screen.getByText("You need 4,000 LP more")).toBeInTheDocument();
    expect(screen.getByText(`${PAYOUT_WALLET.slice(0, 8)}…${PAYOUT_WALLET.slice(-6)}`)).toBeInTheDocument();
    expect(screen.getByText("20 Dec 2026, 02:00 UTC (estimate)")).toBeInTheDocument();
    expect(screen.getByText("One redemption every 7 days.")).toBeInTheDocument();
  });

  it("quotes, warns about the wallet on this device, and redeems only once the box is ticked (TC-FR145-01)", async () => {
    api.captureRedemption.mockResolvedValue(redemption({ lp: 5000 }));
    renderDialog();

    await userEvent.click(screen.getByRole("radio", { name: /^5,000\sLP/ }));
    api.quoteRedemption.mockResolvedValue(quote({ packLp: 5000 }));
    await userEvent.click(screen.getByRole("button", { name: "See my quote" }));

    expect(await screen.findByText("Your quote")).toBeInTheDocument();
    expect(api.quoteRedemption).toHaveBeenCalledWith(5000);
    expect(screen.getByText("3,311.5 MINIMA")).toBeInTheDocument();
    expect(screen.getByText(/Held for 1[45]:/)).toBeInTheDocument();
    expect(screen.getByText(PAYOUT_WALLET)).toBeInTheDocument();
    expect(screen.getByText("1,000 LP")).toBeInTheDocument(); // LP left after: 6,000 − 5,000

    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/This wallet exists only on this device\. The MINIMA goes to the wallet stored on this device/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back up on the Node tab" })).toHaveAttribute("href", "/node");
    const redeem = screen.getByRole("button", { name: /Redeem 5,000\sLP/ });
    expect(redeem).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /I understand that this MINIMA is lost/ }));
    await userEvent.click(redeem);

    expect(await screen.findByText("Requested, not paid yet")).toBeInTheDocument();
    const [quoteId, key] = api.captureRedemption.mock.calls[0];
    expect(quoteId).toBe(QUOTE_ID);
    expect(key).toMatch(/^[\w.:-]{1,128}$/);
    expect(screen.getByText("Payout run")).toBeInTheDocument();
    expect(handlers.onChanged).toHaveBeenCalled();
  });

  it("uses the linked-wallet wording when the wallet is not on this device", async () => {
    renderDialog(redemptionOptions({ walletOnThisDevice: null }));
    await reachConfirm();

    expect(screen.getByText(/The MINIMA goes to your linked wallet and nowhere else/)).toBeInTheDocument();
    expect(screen.queryByText(/This wallet exists only on this device/)).not.toBeInTheDocument();
  });

  it("says the redemption will be checked when the quote is flagged for review", async () => {
    api.quoteRedemption.mockResolvedValue(quote({ review: true }));
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: "See my quote" }));

    expect(await screen.findByText("This redemption will be checked by our team before it is paid.")).toBeInTheDocument();
  });

  it("answers a held redemption with under review and offers cancel", async () => {
    const held = redemption({ status: "held", lp: 1000 });
    api.captureRedemption.mockResolvedValue(held);
    renderDialog();
    await reachConfirm();

    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /Redeem 1,000\sLP/ }));
    expect(await screen.findByText("Your redemption is under review")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel and get LP back" }));

    expect(handlers.onCancelHeld).toHaveBeenCalledWith(held);
  });

  it("turns into an expired quote at 0:00, worked out from expiresAt, and gets a new one with the box unticked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    renderDialog();
    await reachConfirm();
    await userEvent.click(screen.getByRole("checkbox"));

    vi.setSystemTime(Date.now() + 16 * 60_000); // a sleeping tab: the clock jumps, no timer counted it down

    expect(await screen.findByText("This quote has expired. A quote is held for 15 minutes. No LP was taken.", undefined, { timeout: 3000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Get a new quote" }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));

    expect(api.quoteRedemption).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("shows the expired step when Integritas says the quote expired", async () => {
    api.captureRedemption.mockRejectedValue(failure(409, "redemption_quote_expired"));
    renderDialog();
    await reachConfirm();

    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /Redeem 1,000\sLP/ }));

    expect(await screen.findByRole("button", { name: "Get a new quote" })).toBeInTheDocument();
  });

  it("keeps the step after a lost answer and retries with the same key, even past the expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    api.captureRedemption.mockRejectedValueOnce(failure(503, "integritas_unavailable", "Integritas could not be reached."));
    api.captureRedemption.mockResolvedValueOnce(redemption({ lp: 1000 }));
    renderDialog();
    await reachConfirm();

    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /Redeem 1,000\sLP/ }));
    expect(await screen.findByText(/We could not confirm this\. We do not know if it was received\. Trying again is safe/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Redeem/ })).not.toBeInTheDocument();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(screen.queryByText(/This quote has expired/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Requested, not paid yet")).toBeInTheDocument();
    expect(api.captureRedemption.mock.calls[1]).toEqual(api.captureRedemption.mock.calls[0]);
  });

  it("says nothing was spent when Integritas refuses the capture", async () => {
    api.captureRedemption.mockRejectedValue(failure(409, "redemption_out_of_stock", "out of stock"));
    renderDialog();
    await reachConfirm();

    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /Redeem 1,000\sLP/ }));

    expect(await screen.findByText("The redemption was not made")).toBeInTheDocument();
    expect(screen.getByText("No LP was spent.")).toBeInTheDocument();
    expect(screen.getByText("This pack has just run out of stock.")).toBeInTheDocument();
  });

  it("shows a quote refusal in plain words and stays on the packs", async () => {
    api.quoteRedemption.mockRejectedValue(failure(409, "redemption_weekly_limit", "weekly limit"));
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: "See my quote" }));

    expect(await screen.findByText("One redemption every 7 days", { selector: "div" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See my quote" })).toBeInTheDocument();
    expect(handlers.onChanged).toHaveBeenCalled();
  });

  it("lists each blocker of a quote refusal in plain words", async () => {
    api.quoteRedemption.mockRejectedValue(
      failure(409, "redemption_ping_days", "ping days", [
        { code: "ping_days", until: null, have: 22, need: 30 },
        { code: "wallet_hold", until: "2026-12-20T09:05:00.000Z", have: null, need: null },
      ]),
    );
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: "See my quote" }));

    const list = await screen.findByRole("list", { name: "Why it was refused" });
    expect(within(list).getByText("8 more valid days to go")).toBeInTheDocument();
    expect(within(list).getByText("Redeeming opens again 20 Dec 2026, 09:05 UTC")).toBeInTheDocument();
  });

  it("lists each blocker of a capture refusal in plain words", async () => {
    api.captureRedemption.mockRejectedValue(failure(409, "redemption_blocked", "blocked", [{ code: "frozen", until: null, have: null, need: null }]));
    renderDialog();
    await reachConfirm();

    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /Redeem 1,000\sLP/ }));

    expect(await screen.findByText("The redemption was not made")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Why it was refused" });
    expect(within(list).getByText("Your Loyalty Points are frozen")).toBeInTheDocument();
  });

  it("sends the wording version from the options when Integritas gives one", async () => {
    api.declareRedemption.mockResolvedValue({ declaredCountry: "SE", declaredAt: "2026-12-19T12:00:00.000Z" });
    renderDialog(redemptionOptions({ declarationNeeded: true, declarationWordingVer: 3 }));

    await userEvent.selectOptions(screen.getByLabelText("Country where you live"), "SE");
    await userEvent.click(screen.getByRole("checkbox", { name: "I am 18 or over." }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));

    await screen.findByRole("button", { name: "See my quote" });
    expect(api.declareRedemption).toHaveBeenCalledWith("SE", 3);
  });

  it("re-reads the options and asks again when the wording changed, if Integritas gives the version", async () => {
    api.declareRedemption.mockRejectedValue(failure(400, "redemption_stale_wording", "The declaration has changed; reload and read it again"));
    renderDialog(redemptionOptions({ declarationNeeded: true, declarationWordingVer: 2 }));

    await userEvent.selectOptions(screen.getByLabelText("Country where you live"), "SE");
    await userEvent.click(screen.getByRole("checkbox", { name: "I am 18 or over." }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));

    expect(await screen.findByText("The declaration has changed. Read it again and confirm.")).toBeInTheDocument();
    expect(screen.queryByText(/Update Edge Studio/)).not.toBeInTheDocument();
    expect(handlers.onChanged).toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: "I am 18 or over." })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Save and continue" })).toBeDisabled();
  });

  it("starts with the 18+ and country declaration when it is needed, then goes on to the packs (#1558)", async () => {
    api.declareRedemption.mockResolvedValue({ declaredCountry: "SE", declaredAt: "2026-12-19T12:00:00.000Z" });
    renderDialog(redemptionOptions({ declarationNeeded: true, blockers: [{ code: "declaration_needed", until: null, have: null, need: null }] }));

    expect(screen.getByText("Before your first redemption")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save and continue" });
    await userEvent.selectOptions(screen.getByLabelText("Country where you live"), "SE");
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "I am 18 or over." }));
    await userEvent.click(save);

    expect(await screen.findByRole("button", { name: "See my quote" })).toBeInTheDocument();
    expect(api.declareRedemption).toHaveBeenCalledWith("SE", 1);
    expect(handlers.onChanged).toHaveBeenCalled();
  });

  it.each([
    ["redemption_stale_wording", "The declaration has changed. Update Edge Studio, then try again."],
    ["redemption_country_locked", "Your declared country can only be changed by support"],
  ])("explains a refused declaration (%s)", async (code, text) => {
    api.declareRedemption.mockRejectedValue(failure(code === "redemption_stale_wording" ? 400 : 409, code, "Your declared country can only be changed by support"));
    renderDialog(redemptionOptions({ declarationNeeded: true }));

    await userEvent.selectOptions(screen.getByLabelText("Country where you live"), "UA-43");
    await userEvent.click(screen.getByRole("checkbox", { name: "I am 18 or over." }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("goes on to the packs when the declaration was already made", async () => {
    api.declareRedemption.mockRejectedValue(failure(409, "redemption_already_declared"));
    renderDialog(redemptionOptions({ declarationNeeded: true }));

    await userEvent.selectOptions(screen.getByLabelText("Country where you live"), "SE");
    await userEvent.click(screen.getByRole("checkbox", { name: "I am 18 or over." }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));

    expect(await screen.findByRole("button", { name: "See my quote" })).toBeInTheDocument();
  });

  it("shows a blocker that appears after the declaration and keeps the quote off", async () => {
    renderDialog(redemptionOptions({ blockers: [{ code: "region", until: null, have: null, need: null }] }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Redeeming isn't offered in your country")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See my quote" })).toBeDisabled();
  });

  it("closes from the pack step", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalled());
  });
});
