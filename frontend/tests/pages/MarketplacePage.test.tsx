import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../src/components/ToastProvider";
import { MarketplacePage } from "../../src/pages/MarketplacePage";

const api = vi.hoisted(() => ({
  getMarketplaceStatus: vi.fn(),
  getPublisherListings: vi.fn(),
  getPublisherSources: vi.fn(),
  getListingFiles: vi.fn(),
  searchCatalogue: vi.fn(),
  getEarnings: vi.fn(),
  connectMarketplace: vi.fn(),
  disconnectMarketplace: vi.fn(),
}));
vi.mock("../../src/features/marketplace/marketplaceApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/features/marketplace/marketplaceApi")>()),
  ...api,
}));

function renderPage() {
  return render(
    <ToastProvider>
      <MarketplacePage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getPublisherSources.mockResolvedValue([]);
  api.getListingFiles.mockResolvedValue({});
});

describe("MarketplacePage", () => {
  it("says the marketplace is configured and where, and shows the seller's listings", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: true, url: "https://market.example", role: "owner" });
    api.getPublisherListings.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("Marketplace configured: https://market.example.")).toBeInTheDocument();
    expect(await screen.findByText("No listings yet")).toBeInTheDocument();
  });

  it("connects from the page: the admin pastes the installation key and the listings appear", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: false, url: null, role: "owner", source: "none", sellerId: null });
    api.connectMarketplace.mockResolvedValue({ configured: true, url: "https://market.edgestudio.technology", role: "owner", source: "app", sellerId: null });
    api.getPublisherListings.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByRole("heading", { name: "Connect to the marketplace" })).toBeInTheDocument();
    expect(api.getPublisherListings).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Marketplace address")).toHaveValue("https://market.edgestudio.technology");
    const key = screen.getByLabelText("Installation key");
    expect(key).toHaveAttribute("type", "password");
    await userEvent.type(key, "esk_pasted-key");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(api.connectMarketplace).toHaveBeenCalledWith("https://market.edgestudio.technology", "esk_pasted-key");
    expect(await screen.findByText("No listings yet")).toBeInTheDocument();
    expect(screen.queryByLabelText("Installation key")).not.toBeInTheDocument();
  });

  it("says why the marketplace refused the key, and keeps the form", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: false, url: null, role: "owner", source: "none", sellerId: null });
    api.connectMarketplace.mockRejectedValue(new Error("The marketplace refused this installation key."));
    renderPage();
    await userEvent.type(await screen.findByLabelText("Installation key"), "esk_wrong");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByText("The marketplace refused this installation key.")).toBeInTheDocument();
    expect(screen.getByLabelText("Installation key")).toBeInTheDocument();
  });

  it("asks a viewer to have an admin connect", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: false, url: null, role: "viewer", source: "none", sellerId: null });
    renderPage();
    expect(await screen.findByText(/An admin can connect this installation/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Installation key")).not.toBeInTheDocument();
  });

  it("names the seller, and disconnects a connection made in the app", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: true, url: "https://market.example", role: "owner", source: "app", sellerId: "PrimeData" });
    api.getPublisherListings.mockResolvedValue([]);
    api.disconnectMarketplace.mockResolvedValue({ configured: false, url: null, role: "owner", source: "none", sellerId: null });
    renderPage();
    expect(await screen.findByText("Connected as seller PrimeData.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(api.disconnectMarketplace).toHaveBeenCalledOnce();
    expect(await screen.findByLabelText("Installation key")).toBeInTheDocument();
  });

  it("explains an environment key with an invalid address instead of offering a form that cannot work", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: false, url: null, role: "owner", source: "env", sellerId: null });
    renderPage();
    expect(await screen.findByText(/environment file sets a marketplace key, but its address is not valid/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Installation key")).not.toBeInTheDocument();
  });

  it("shows a connection set by the installation as read-only", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: true, url: "https://market.example", role: "owner", source: "env", sellerId: null });
    api.getPublisherListings.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText(/Set by this installation's environment file/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect" })).not.toBeInTheDocument();
  });

  it("TC-FR01-06 Module loads when the marketplace backend is unreachable: Marketplace service unavailable with Retry", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: true, url: "https://market.example", role: "owner" });
    api.getPublisherListings.mockRejectedValueOnce(Object.assign(new Error("Marketplace service unavailable"), { status: 503 })).mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("Marketplace service unavailable")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Marketplace" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No listings yet")).toBeInTheDocument();
  });

  it("switches to the catalogue", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: true, url: "https://market.example", role: "owner" });
    api.getPublisherListings.mockResolvedValue([]);
    api.searchCatalogue.mockResolvedValue([]);
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: "Catalogue" }));
    expect(await screen.findByText("No listings found")).toBeInTheDocument();
  });

  it("TC-FR12-19 the publisher opens their earnings from the Marketplace page", async () => {
    api.getMarketplaceStatus.mockResolvedValue({ configured: true, url: "https://market.example", role: "owner" });
    api.getPublisherListings.mockResolvedValue([]);
    api.getEarnings.mockResolvedValue({ transactions: [], totals: { grossCents: 0, refundedCents: 0, commissionCents: 0, netCents: 0 }, payoutCredit: "0" });
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: "Earnings" }));
    expect(await screen.findByText("No sales yet")).toBeInTheDocument();
  });

  it("offers a retry when the status itself cannot be loaded", async () => {
    api.getMarketplaceStatus.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ configured: false, url: null, role: "owner" });
    renderPage();
    expect(await screen.findByText("Marketplace status unavailable")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Connect to the marketplace" })).toBeInTheDocument();
  });
});
