import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../src/components/ToastProvider";
import { LoyaltyRedeemSection } from "../../../src/features/loyalty/LoyaltyRedeemSection";
import { PAYOUT_WALLET, redemption, redemptionOptions } from "./loyaltyFixtures";

const api = vi.hoisted(() => ({
  getRedemptionOptions: vi.fn(),
  getRedemptions: vi.fn(),
  askStockEmail: vi.fn(),
  cancelRedemption: vi.fn(),
  declareRedemption: vi.fn(),
  quoteRedemption: vi.fn(),
  captureRedemption: vi.fn(),
}));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);
const auth = vi.hoisted(() => ({ role: "admin" }));
vi.mock("../../../src/features/auth/hooks", () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const failure = (status: number, errorCode?: string, message = "refused") => Object.assign(new Error(message), { status, errorCode });
const onBalanceChanged = vi.fn();

function renderSection(available = 6000) {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <LoyaltyRedeemSection available={available} onBalanceChanged={onBalanceChanged} />
      </ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  onBalanceChanged.mockReset();
  auth.role = "admin";
  api.getRedemptionOptions.mockResolvedValue(redemptionOptions());
  api.getRedemptions.mockResolvedValue({ items: [], nextCursor: null });
});

describe("LoyaltyRedeemSection: states", () => {
  it("says redeeming isn't open yet and shows no price, wallet or button while closed (TC-FR170-01)", async () => {
    api.getRedemptionOptions.mockResolvedValue(
      redemptionOptions({ open: false, packs: [{ lp: 1000, state: "available" }], blockers: [{ code: "not_open", until: null, have: null, need: null }], walletAddress: null, nextPayoutRunAt: null }),
    );
    renderSection();

    expect(await screen.findByText(/Redeeming isn't open yet\. You keep earning\./)).toBeInTheDocument();
    expect(screen.getByText("Not open yet", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/MINIMA$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Next payout run/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Spend LP" })).not.toBeInTheDocument();
  });

  it("shows the LP-06 not-switched-on state while the programme is off", async () => {
    api.getRedemptionOptions.mockResolvedValue(redemptionOptions({ open: false, packs: [], blockers: [{ code: "programme_off", until: null, have: null, need: null }] }));
    renderSection();

    expect(await screen.findByText("Not switched on yet")).toBeInTheDocument();
  });

  it("shows not available while Integritas has no redemption routes yet", async () => {
    api.getRedemptionOptions.mockRejectedValue(failure(404, "redemption_not_available"));
    api.getRedemptions.mockRejectedValue(failure(404, "redemption_not_available"));
    renderSection();

    expect(await screen.findByText("Not available yet")).toBeInTheDocument();
    expect(screen.queryByText("Your redemptions could not be loaded")).not.toBeInTheDocument();
  });

  it("asks to connect Integritas when the device is not connected", async () => {
    api.getRedemptionOptions.mockRejectedValue(failure(409, "integritas_not_connected"));
    renderSection();

    expect(await screen.findByText("Not connected")).toBeInTheDocument();
  });

  it("shows an error state with retry when Integritas cannot be reached", async () => {
    api.getRedemptionOptions.mockRejectedValueOnce(failure(503, "integritas_unavailable", "Integritas could not be reached. Try again later."));
    renderSection();

    expect(await screen.findByText("Redeeming unavailable")).toBeInTheDocument();
    expect(screen.getByText("Integritas could not be reached. Try again later.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /try again|retry/i }));
    expect(await screen.findByRole("button", { name: "Spend LP" })).toBeEnabled();
  });

  it("lists every blocker at once with its progress or end time, and keeps Spend LP off (TC-FR171-01/02)", async () => {
    api.getRedemptionOptions.mockResolvedValue(
      redemptionOptions({
        blockers: [
          { code: "email_unverified", until: null, have: null, need: null },
          { code: "ping_days", until: null, have: 22, need: 30 },
          { code: "wallet_hold", until: "2026-12-20T09:05:00.000Z", have: null, need: null },
          { code: "brand_new_code", until: null, have: null, need: null },
        ],
      }),
    );
    renderSection();

    const list = await screen.findByRole("list", { name: "What blocks redeeming" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(within(list).getByText("Verify your email to redeem")).toBeInTheDocument();
    expect(within(list).getByText(/You have 22\./)).toBeInTheDocument();
    expect(within(list).getByText("Redeeming opens again 20 Dec 2026, 09:05 UTC")).toBeInTheDocument();
    expect(within(list).getByText("Redeeming is on hold for now")).toBeInTheDocument();
    const packs = screen.getByRole("list", { name: "Packs" });
    expect(within(packs).getAllByText("Not available right now")).toHaveLength(2);
    expect(within(packs).getByText("You need 4,000 LP more")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Spend LP" })).toBeDisabled();
  });

  it("asks to link a wallet first when none is linked", async () => {
    api.getRedemptionOptions.mockResolvedValue(redemptionOptions({ walletAddress: null, walletOnThisDevice: null, blockers: [{ code: "no_wallet", until: null, have: null, need: null }] }));
    renderSection();

    expect(await screen.findByText("Link a wallet first")).toBeInTheDocument();
  });

  it("shows prices, the wallet on this device, the payout run and the weekly rule while open", async () => {
    renderSection();

    expect(await screen.findByText("$10 of MINIMA")).toBeInTheDocument();
    expect(screen.getAllByText("Available")).toHaveLength(2);
    expect(screen.getByText(/Paid to this device's wallet/)).toBeInTheDocument();
    expect(screen.getByText(`${PAYOUT_WALLET.slice(0, 8)}…${PAYOUT_WALLET.slice(-6)}`)).toBeInTheDocument();
    expect(screen.getByText("Next payout run: 20 Dec 2026, 02:00 UTC (estimate)")).toBeInTheDocument();
    expect(screen.getByText("One redemption every 7 days.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Spend LP" })).toBeEnabled();
  });

  it("says your linked wallet when the wallet is not on this node", async () => {
    api.getRedemptionOptions.mockResolvedValue(redemptionOptions({ walletOnThisDevice: false }));
    renderSection();

    expect(await screen.findByText(/Paid to your linked wallet/)).toBeInTheDocument();
  });

  it("builds out-of-stock lines from stockReturnsAt (TC-FR184-02)", async () => {
    api.getRedemptionOptions.mockResolvedValue(
      redemptionOptions({ packs: [{ lp: 1000, usd: 1, state: "available" }, { lp: 5000, usd: 10, state: "out_of_stock" }] }),
    );
    renderSection();

    expect(await screen.findByText("Out of stock for now")).toBeInTheDocument();
    expect(screen.queryByText(/Back on/)).not.toBeInTheDocument();
  });

  it("offers one email when every affordable pack is gone, then says it is asked (FR-185)", async () => {
    const gone = redemptionOptions({
      stockReturnsAt: "2027-01-01T00:00:00.000Z",
      packs: [
        { lp: 1000, usd: 1, state: "out_of_stock" },
        { lp: 5000, usd: 10, state: "out_of_stock" },
      ],
    });
    api.getRedemptionOptions.mockResolvedValueOnce(gone).mockResolvedValue({ ...gone, stockEmail: true });
    api.askStockEmail.mockResolvedValue({ asked: true });
    renderSection();

    expect(await screen.findByText(/This month's packs are gone\. Your LP stays in your balance\. New packs come on 1 Jan 2027/)).toBeInTheDocument();
    expect(screen.getAllByText("Out of stock. Back on 1 Jan 2027")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Spend LP" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Email me when they are back" }));

    expect(await screen.findByText("We email you when they are back.")).toBeInTheDocument();
    expect(api.askStockEmail).toHaveBeenCalledTimes(1);
  });

  it("shows a toast when asking for the email fails", async () => {
    api.getRedemptionOptions.mockResolvedValue(redemptionOptions({ packs: [{ lp: 1000, usd: 1, state: "out_of_stock" }] }));
    api.askStockEmail.mockRejectedValue(failure(409, "redemption_not_out_of_stock", "not out of stock"));
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Email me when they are back" }));

    expect(await screen.findByText("Not asked")).toBeInTheDocument();
  });

  it("re-reads the options when the page is focused again (FR-184)", async () => {
    renderSection();
    await screen.findByRole("button", { name: "Spend LP" });
    expect(api.getRedemptionOptions).toHaveBeenCalledTimes(1);

    fireEvent.focus(window);

    await waitFor(() => expect(api.getRedemptionOptions).toHaveBeenCalledTimes(2));
  });

  it("lets a viewer see everything but not spend or cancel", async () => {
    auth.role = "viewer";
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "held" })], nextCursor: null });
    renderSection();

    expect(await screen.findByText("Only an admin can spend LP.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Spend LP" })).not.toBeInTheDocument();
    expect(await screen.findByText("Under review")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel and get LP back" })).not.toBeInTheDocument();
  });
});

describe("LoyaltyRedeemSection: redemptions", () => {
  it("never shows a sending redemption as paid (TC-FR172-01)", async () => {
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "sending", nextPayoutRunAt: null })], nextCursor: null });
    renderSection();

    expect(await screen.findByText("Sending")).toBeInTheDocument();
    expect(screen.getByText("Waiting for the network to confirm.")).toBeInTheDocument();
    expect(screen.queryByText("Paid")).not.toBeInTheDocument();
  });

  it("shows a queued redemption with its expected payout run", async () => {
    api.getRedemptions.mockResolvedValue({ items: [redemption()], nextCursor: null });
    renderSection();

    expect(await screen.findByText("Requested")).toBeInTheDocument();
    expect(screen.getByText("Expected payout run: 20 Dec 2026, 02:00 UTC (estimate)")).toBeInTheDocument();
  });

  it("says under review for a held one, offers cancel and names no check (TC-FR172-02)", async () => {
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "held", heldOver3Days: true })], nextCursor: null });
    renderSection();

    const row = (await screen.findByText("Still under review")).closest("li")!;
    expect(within(row).getByText(/Taking longer than 3 working days/)).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Cancel and get LP back" })).toBeInTheDocument();
    expect(row.textContent).not.toMatch(/wallet|shared|IP|flag|match/i);
  });

  it("cancels a held redemption after confirmation and says the LP is back only on cancelled", async () => {
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "held" })], nextCursor: null });
    api.cancelRedemption.mockResolvedValue(redemption({ status: "cancelled" }));
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Cancel and get LP back" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Your 5,000 LP goes back to your available balance. No MINIMA is sent.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel redemption" }));

    expect(await screen.findByText("Redemption cancelled")).toBeInTheDocument();
    expect(api.cancelRedemption).toHaveBeenCalledWith("6763a0f1c2b3d4e5f6a7b8c9");
    expect(onBalanceChanged).toHaveBeenCalled();
  });

  it("keeps a held redemption when the owner chooses Keep it", async () => {
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "held" })], nextCursor: null });
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Cancel and get LP back" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.cancelRedemption).not.toHaveBeenCalled();
  });

  it("explains a cancel that came too late", async () => {
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "held" })], nextCursor: null });
    api.cancelRedemption.mockRejectedValue(failure(409, "redemption_not_held", "not held"));
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Cancel and get LP back" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel redemption" }));

    expect(await screen.findByText("It was already decided, so it can no longer be cancelled.")).toBeInTheDocument();
    expect(screen.queryByText("Redemption cancelled")).not.toBeInTheDocument();
  });

  it("shows a paid redemption with its time, transaction and the incoming payment (TC-FR69-01)", async () => {
    const txId = `0x${"AB".repeat(32)}`;
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "paid", paidAt: "2026-12-20T02:10:00.000Z", txId, outputMinima: "6622", inWallet: true })], nextCursor: null });
    renderSection();

    expect(await screen.findByText("Paid")).toBeInTheDocument();
    expect(screen.getByText("Paid 20 Dec 2026, 02:10 UTC")).toBeInTheDocument();
    expect(screen.getByTitle(txId)).toBeInTheDocument();
    expect(screen.getByText(/^Paid as part of a combined payment of 6,622\sMINIMA\.$/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See the incoming payment in Wallet" })).toHaveAttribute("href", `/wallet?q=${txId}&direction=in`);
  });

  it("says the payment is not in Wallet yet, with no link and no combined text, before the wallet row is synced (TC-FR69-01)", async () => {
    const txId = `0x${"CD".repeat(32)}`;
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status: "paid", paidAt: "2026-12-20T02:10:00.000Z", txId, outputMinima: "3311.0", inWallet: false })], nextCursor: null });
    renderSection();

    expect(await screen.findByText("The incoming payment is not in this device's Wallet yet.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /incoming payment/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/combined payment/)).not.toBeInTheDocument();
  });

  it.each([
    ["failed", "Not sent"],
    ["cancelled", "Cancelled"],
    ["rejected", "Not approved"],
  ] as const)("labels a %s redemption", async (status, label) => {
    api.getRedemptions.mockResolvedValue({ items: [redemption({ status })], nextCursor: null });
    renderSection();

    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it("loads older redemptions with the cursor", async () => {
    api.getRedemptions.mockImplementation(async (cursor?: string) =>
      cursor ? { items: [redemption({ id: "b", status: "cancelled" })], nextCursor: null } : { items: [redemption({ id: "a" })], nextCursor: "1766000000000_a" },
    );
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Show older" }));

    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
    expect(api.getRedemptions).toHaveBeenLastCalledWith("1766000000000_a");
    expect(screen.queryByRole("button", { name: "Show older" })).not.toBeInTheDocument();
  });

  it("shows an alert with retry when the redemptions cannot be loaded, while the packs still work", async () => {
    api.getRedemptions.mockRejectedValueOnce(failure(503, "integritas_unavailable", "Integritas could not be reached. Try again later."));
    api.getRedemptions.mockResolvedValue({ items: [redemption()], nextCursor: null });
    renderSection();

    expect(await screen.findByText("Your redemptions could not be loaded")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Spend LP" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Requested")).toBeInTheDocument();
  });
});

describe("LoyaltyRedeemSection: both parts failing", () => {
  it("shows one error state, not a second alert for the list", async () => {
    api.getRedemptionOptions.mockRejectedValue(failure(503, "integritas_unavailable", "Integritas could not be reached. Try again later."));
    api.getRedemptions.mockRejectedValue(failure(503, "integritas_unavailable", "Integritas could not be reached. Try again later."));
    renderSection();

    expect(await screen.findByText("Redeeming unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Your redemptions could not be loaded")).not.toBeInTheDocument();
  });
});
