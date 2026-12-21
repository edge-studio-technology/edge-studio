import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../src/components/ToastProvider";
import { LoyaltyWalletSection } from "../../../src/features/loyalty/LoyaltyWalletSection";
import type { LoyaltyWalletStatus } from "../../../src/features/loyalty/loyaltyTypes";
// The real Integritas GET /api/loyalty/wallet response, shared with integritas-website's tests.
import walletStatus from "../../../../backend/tests/fixtures/loyalty/wallet-status.json";

const api = vi.hoisted(() => ({ getLoyaltyWallet: vi.fn(), bindLoyaltyWallet: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);
const auth = vi.hoisted(() => ({ role: "admin" }));
vi.mock("../../../src/features/auth/hooks", () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const status = (state: keyof typeof walletStatus, overrides: Partial<LoyaltyWalletStatus> = {}) =>
  ({ ...walletStatus[state].data, ...overrides }) as LoyaltyWalletStatus;
const failure = (status: number, errorCode?: string, message = "refused") => Object.assign(new Error(message), { status, errorCode });
const MX_1 = walletStatus.linked.data.address;
const MX_2 = walletStatus.pending.data.pendingAddress;

function renderSection() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <LoyaltyWalletSection />
      </ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.getLoyaltyWallet.mockReset();
  api.bindLoyaltyWallet.mockReset();
  auth.role = "admin";
  vi.useRealTimers();
});

describe("LoyaltyWalletSection (08j)", () => {
  it("offers to link this node's wallet when none is linked", async () => {
    api.getLoyaltyWallet.mockResolvedValue(status("none"));
    renderSection();

    expect(await screen.findByText("Not linked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use this node's wallet" })).toBeEnabled();
  });

  it("shows the linked wallet with the backup warning", async () => {
    api.getLoyaltyWallet.mockResolvedValue(status("linked"));
    renderSection();

    expect(await screen.findByText("Linked")).toBeInTheDocument();
    expect(screen.getByText(MX_1!)).toBeInTheDocument();
    expect(screen.getByText(/unless you have a backup/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use another address of this node" })).toBeInTheDocument();
  });

  it("points to the Integritas website to confirm a pending change, with its deadline", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T15:00:00.000Z"), toFake: ["Date"] });
    api.getLoyaltyWallet.mockResolvedValue(status("pending"));
    renderSection();

    expect(await screen.findByText("Confirm the change")).toBeInTheDocument();
    expect(screen.getByText(MX_2!)).toBeInTheDocument();
    expect(screen.getByText(MX_1!)).toBeInTheDocument();
    expect(screen.getByText(/confirm this wallet by 19 Dec 2026, 14:20 UTC/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Confirm or cancel on the Integritas website" });
    expect(link).toHaveAttribute("href", "https://integritas.example/loyalty/confirm-wallet");
    expect(screen.queryByRole("button", { name: /wallet/i })).not.toBeInTheDocument();
  });

  it("keeps showing the 24-hour hold while a newer change waits for confirmation", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T15:00:00.000Z"), toFake: ["Date"] });
    api.getLoyaltyWallet.mockResolvedValue(status("pending", { holdUntil: "2026-12-19T09:05:00.000Z" }));
    renderSection();

    expect(await screen.findByText("Confirm the change")).toBeInTheDocument();
    expect(screen.getByText(/You can redeem again from 19 Dec 2026, 09:05 UTC/)).toBeInTheDocument();
  });

  it("says a pending change expired and lets an admin start again", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-20T00:00:00.000Z"), toFake: ["Date"] });
    api.getLoyaltyWallet.mockResolvedValue(status("pending"));
    renderSection();

    expect(await screen.findByText("Request expired")).toBeInTheDocument();
    expect(screen.getByText(/was not confirmed in time/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use this node's wallet" })).toBeInTheDocument();
  });

  it("shows the 24-hour hold with the time redeeming opens again", async () => {
    api.getLoyaltyWallet.mockResolvedValue(status("hold"));
    renderSection();

    expect(await screen.findByText("Redeeming paused")).toBeInTheDocument();
    expect(screen.getByText(/You can redeem again from 19 Dec 2026, 14:20 UTC/)).toBeInTheDocument();
  });

  it("links only after the backup is acknowledged, then reloads and confirms with a toast", async () => {
    const user = userEvent.setup();
    api.getLoyaltyWallet.mockResolvedValueOnce(status("none")).mockResolvedValueOnce(status("linked"));
    api.bindLoyaltyWallet.mockResolvedValue({ status: "bound", address: MX_1 });
    renderSection();

    await user.click(await screen.findByRole("button", { name: "Use this node's wallet" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Link wallet" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByLabelText(/I have a backup/));
    await user.click(confirm);

    expect(api.bindLoyaltyWallet).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Wallet linked")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Linked")).toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("tells the owner to confirm on the website when the bind starts a change", async () => {
    const user = userEvent.setup();
    api.getLoyaltyWallet.mockResolvedValueOnce(status("linked")).mockResolvedValueOnce(status("pending"));
    api.bindLoyaltyWallet.mockResolvedValue({ status: "pending_confirmation", address: MX_2 });
    renderSection();

    await user.click(await screen.findByRole("button", { name: "Use another address of this node" }));
    await user.click(within(screen.getByRole("dialog")).getByLabelText(/I have a backup/));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Link wallet" }));

    expect(await screen.findByText("Confirm the change on the Integritas website")).toBeInTheDocument();
  });

  it("shows a failed link as a toast and keeps the dialog open", async () => {
    const user = userEvent.setup();
    api.getLoyaltyWallet.mockResolvedValue(status("none"));
    api.bindLoyaltyWallet.mockRejectedValue(failure(503, "node_cannot_sign", "This node could not sign with the wallet's key. Nothing was changed."));
    renderSection();

    await user.click(await screen.findByRole("button", { name: "Use this node's wallet" }));
    await user.click(within(screen.getByRole("dialog")).getByLabelText(/I have a backup/));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Link wallet" }));

    expect(await screen.findByText("This node could not sign with the wallet's key. Nothing was changed.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("lets only an admin link a wallet", async () => {
    auth.role = "viewer";
    api.getLoyaltyWallet.mockResolvedValue(status("none"));
    renderSection();

    expect(await screen.findByText("Only an admin can link a wallet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use this node's wallet" })).not.toBeInTheDocument();
  });

  it.each([
    [failure(409, "integritas_not_connected"), "Connect Integritas to start earning"],
    [failure(404, "loyalty_not_enabled"), "Loyalty Points aren't switched on yet."],
  ])("shows the LP-06 state when not linked to Integritas or switched off", async (error, text) => {
    api.getLoyaltyWallet.mockRejectedValue(error);
    renderSection();

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use this node's wallet" })).not.toBeInTheDocument();
  });

  it("shows an unavailable wallet in place with a retry", async () => {
    const user = userEvent.setup();
    api.getLoyaltyWallet.mockRejectedValueOnce(failure(503, "integritas_unavailable")).mockResolvedValueOnce(status("linked"));
    renderSection();

    expect(await screen.findByText("Payout wallet unavailable")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Linked")).toBeInTheDocument();
  });
});
