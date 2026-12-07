// A15: the Wallet page's marketplace payout card. The marketplace API is mocked.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../src/components/ToastProvider";
import { MarketplacePayoutWallet } from "../../../src/features/marketplace/MarketplacePayoutWallet";

const api = vi.hoisted(() => ({
  getMarketplaceStatus: vi.fn(),
  getPayoutWallet: vi.fn(),
  setPayoutWallet: vi.fn(),
}));
vi.mock("../../../src/features/marketplace/marketplaceApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/marketplace/marketplaceApi")>()),
  ...api,
}));

const ADDRESS = `0x${"ab".repeat(32)}`;
const show = () =>
  render(
    <ToastProvider>
      <MarketplacePayoutWallet />
    </ToastProvider>,
  );

beforeEach(() => {
  vi.resetAllMocks();
  api.getMarketplaceStatus.mockResolvedValue({
    configured: true,
    url: "https://market.example",
    role: "owner",
  });
});

describe("MarketplacePayoutWallet", () => {
  it("shows nothing when the marketplace is not configured", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: false, url: null, role: "owner" });
    const { container } = show();
    await vi.waitFor(() => expect(api.getMarketplaceStatus).toHaveBeenCalled());
    expect(container.textContent).toBe("");
    expect(api.getPayoutWallet).not.toHaveBeenCalled();
  });

  it("says that no wallet is set yet, and sets this node's own address when the field is left empty", async () => {
    api.getPayoutWallet.mockResolvedValue({ address: null, changedAt: null, payableFrom: null });
    api.setPayoutWallet.mockResolvedValue({ address: ADDRESS });
    show();
    expect(await screen.findByText(/No payout wallet yet/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save payout wallet" }));
    expect(api.setPayoutWallet).toHaveBeenCalledWith(undefined);
    expect(api.getPayoutWallet).toHaveBeenCalledTimes(2); // reloaded after saving
  });

  it("shows the current wallet and when a changed one starts being paid, and saves a chosen address", async () => {
    api.getPayoutWallet.mockResolvedValue({
      address: ADDRESS,
      changedAt: "2026-12-07T10:00:00.000Z",
      payableFrom: "2099-12-08T10:00:00.000Z",
    });
    api.setPayoutWallet.mockResolvedValue({ address: ADDRESS });
    show();
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
    expect(screen.getByText(/Payouts to this address start after/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("New payout address"), `  ${ADDRESS}  `);
    await userEvent.click(screen.getByRole("button", { name: "Save payout wallet" }));
    expect(api.setPayoutWallet).toHaveBeenCalledWith(ADDRESS);
  });

  it("shows why a change was refused", async () => {
    api.getPayoutWallet.mockResolvedValue({ address: ADDRESS, changedAt: null, payableFrom: null });
    api.setPayoutWallet.mockRejectedValue(
      new Error("Only the Edge Studio node that set the payout wallet can change it."),
    );
    show();
    await screen.findByText(ADDRESS);
    await userEvent.click(screen.getByRole("button", { name: "Save payout wallet" }));
    expect(
      await screen.findByText(
        "Only the Edge Studio node that set the payout wallet can change it.",
      ),
    ).toBeTruthy();
  });
});
