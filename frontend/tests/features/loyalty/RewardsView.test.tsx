import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RewardsView } from "../../../src/features/loyalty/RewardsView";
import type { LoyaltyEarnings } from "../../../src/features/loyalty/loyaltyTypes";
import { loyaltySummary, referralPage } from "./loyaltyFixtures";

const api = vi.hoisted(() => ({
  getLoyaltySummary: vi.fn(),
  getLoyaltyEarnings: vi.fn(),
  getLoyaltyHistory: vi.fn(),
  getLoyaltyToday: vi.fn(),
  linkLoyaltySeller: vi.fn(),
  getLoyaltyReferral: vi.fn(),
  bindLoyaltyReferral: vi.fn(),
}));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);
vi.mock("../../../src/features/loyalty/LoyaltyHardwareIdCard", () => ({ LoyaltyHardwareIdCard: () => null }));
vi.mock("../../../src/features/loyalty/LoyaltyWalletSection", () => ({ LoyaltyWalletSection: () => <h2>Payout wallet</h2> }));
vi.mock("../../../src/features/loyalty/LoyaltyRedeemSection", () => ({ LoyaltyRedeemSection: () => <h2>Spend LP</h2> }));
vi.mock("../../../src/features/auth/hooks", () => ({ useAuth: () => ({ user: { role: "admin" } }) }));

const failure = (status: number, errorCode?: string) => Object.assign(new Error("refused"), { status, errorCode });


const earnings: LoyaltyEarnings = {
  range: "30d",
  unit: "day",
  buckets: [
    { start: "2026-12-16", bySource: { uptime: 20, welcome: 100 } },
    { start: "2026-12-17", bySource: { uptime: 24 } },
  ],
  totals: { uptime: 44, welcome: 100 },
};

function renderView() {
  return render(
    <MemoryRouter>
      <RewardsView />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.getLoyaltySummary.mockResolvedValue(loyaltySummary());
  api.getLoyaltyReferral.mockResolvedValue(referralPage());
  api.getLoyaltyEarnings.mockResolvedValue(earnings);
  api.getLoyaltyToday.mockResolvedValue({ day: "2026-12-17", upSlots: 207, slotsSoFar: 240, uptimePct: 71, dayEndsAt: "2026-12-18T00:00:00.000Z" });
  api.getLoyaltyHistory.mockResolvedValue({
    items: [{ id: "e1", at: "2026-12-17T08:00:00.000Z", kind: "earned", source: "uptime", lp: 24, state: "vested", multipliers: { uptime: 1, tenure: 1.2, share: 1 } }],
    page: 1,
    pageSize: 20,
    total: 1,
    totalPages: 1,
  });
});

describe("RewardsView", () => {
  // A width-less @container inside the page's flex column collapses to its content width (#1596).
  it.each([
    ["with an account", true, "12,480 LP"],
    ["without an account", false, "No Loyalty Points yet"],
  ])("fills the available width %s", async (_label, hasAccount, marker) => {
    if (!hasAccount) api.getLoyaltySummary.mockResolvedValue(loyaltySummary({ hasAccount: false, balance: { available: 0, pending: 0, held: 0 } }));
    const { container } = renderView();
    await screen.findByText(marker);

    const page = container.querySelector(".\\@container");
    expect(page).toHaveClass("w-full", "grid-cols-1");
  });

  it("shows the balances, today, this device and the rules (FR-38 to FR-42)", async () => {
    renderView();

    expect((await screen.findByText("12,480 LP")).textContent).toBe("12,480\u00a0LP"); // a non-breaking space, as specified
    expect(screen.getByText("340 LP")).toBeInTheDocument();
    expect(await screen.findByText(/Online 71% of today\. Reach 80% for 31 LP\./)).toBeInTheDocument();
    expect(screen.getByText(/143 days of service: your daily LP is multiplied by 1\.2\./)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How LP works" })).toBeInTheDocument();
  });

  it("shows the expiring, frozen and below-zero notices", async () => {
    api.getLoyaltySummary.mockResolvedValue(
      loyaltySummary({ frozen: true, balance: { available: -50, pending: 0, held: 0 }, expiringSoon: { lp: 320, at: "2027-01-04T10:00:00.000Z" } }),
    );

    renderView();

    expect(await screen.findByText(/Your Loyalty Points are frozen/)).toBeInTheDocument();
    expect(screen.getByText(/Your balance is below zero/)).toBeInTheDocument();
    expect(screen.getByText(/320 LP expires on 4 Jan 2027/)).toBeInTheDocument();
  });

  it("names the device that earns when it is another one", async () => {
    api.getLoyaltySummary.mockResolvedValue(
      loyaltySummary({ device: { earning: false, share: 0, tenureDays: 0, tenureMultiplier: 1, earningDeviceName: "Studio-PC" } }),
    );

    renderView();

    expect(await screen.findByText("Studio-PC earns instead")).toBeInTheDocument();
  });

  it.each([
    [failure(404, "loyalty_not_enabled"), "Loyalty Points aren't switched on yet."],
    [failure(409, "integritas_not_connected"), "Connect Integritas to start earning"],
    [failure(503, "integritas_unavailable"), "Loyalty Points could not be loaded."],
  ])("shows its own message and no number when the summary fails (%#)", async (error, message) => {
    api.getLoyaltySummary.mockRejectedValue(error);

    renderView();

    expect(await screen.findByText(message, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(/\d LP/)).not.toBeInTheDocument();
  });

  it("shows how to start, not a zero, when there is no account yet", async () => {
    api.getLoyaltySummary.mockResolvedValue(loyaltySummary({ hasAccount: false, balance: { available: 0, pending: 0, held: 0 } }));
    api.getLoyaltyReferral.mockResolvedValue(referralPage({ items: [], total: 0, peopleCount: 0, totalEarnedLp: 0, enterCode: { allowed: true, until: "2026-12-18T09:30:00.000Z" } }));

    renderView();

    expect(await screen.findByText("No Loyalty Points yet")).toBeInTheDocument();
    // A new account can still enter the code of the person who invited it (FR-155).
    expect(await screen.findByLabelText("Invite code")).toBeInTheDocument();
    expect(screen.queryByText("0 LP")).not.toBeInTheDocument();
    // A wallet can be linked before the first LP is earned (08j).
    expect(screen.getByRole("heading", { name: "Payout wallet" })).toBeInTheDocument();
  });

  it("shows Spend LP below the balance and above LP earned, and not without an account (08h)", async () => {
    renderView();

    await screen.findByRole("heading", { name: "LP earned" });
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings.indexOf("Spend LP")).toBe(headings.indexOf("LP earned") - 1);
  });

  it("leaves Spend LP out while there are no Loyalty Points yet", async () => {
    api.getLoyaltySummary.mockResolvedValue(loyaltySummary({ hasAccount: false }));
    renderView();

    expect(await screen.findByText("No Loyalty Points yet")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Spend LP" })).not.toBeInTheDocument();
  });

  it("shows the payout wallet right below the ways to earn (08j)", async () => {
    renderView();

    const ways = await screen.findByRole("heading", { name: "Ways to earn LP" });
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings.indexOf("Payout wallet")).toBe(headings.indexOf(ways.textContent) + 1);
  });

  it.each([
    [404, "loyalty_not_enabled", "Not switched on yet"],
    [409, "integritas_not_connected", "Not connected"],
    [503, "integritas_unavailable", "Unavailable"],
  ] as const)("shows only the reason when the summary fails with %i", async (status, errorCode, title) => {
    api.getLoyaltySummary.mockRejectedValue(failure(status, errorCode));

    renderView();

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText(/\d LP/)).not.toBeInTheDocument();
    expect(api.getLoyaltyEarnings).not.toHaveBeenCalled();
  });

  it("keeps the loaded page when a quiet refresh fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView();
    await screen.findByText("12,480 LP");
    api.getLoyaltySummary.mockRejectedValue(failure(503, "integritas_unavailable"));

    await vi.advanceTimersByTimeAsync(60_000);

    expect(api.getLoyaltySummary).toHaveBeenCalledTimes(2);
    expect(screen.getByText("12,480 LP")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("keeps the rest of the page when one part fails", async () => {
    api.getLoyaltyEarnings.mockRejectedValue(failure(503, "integritas_unavailable"));

    renderView();

    expect(await screen.findByText("12,480 LP")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("loads history only when it is opened", async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText("12,480 LP");
    expect(api.getLoyaltyHistory).not.toHaveBeenCalled();

    await user.click(screen.getByText("LP history"));

    const table = await screen.findByRole("table", { name: "LP history" });
    expect(within(table).getByText("Uptime")).toBeInTheDocument();
    expect(api.getLoyaltyHistory).toHaveBeenCalledWith(1, 20);
  });

  it("links the Marketplace seller and shows the seller id, or the reason", async () => {
    const user = userEvent.setup();
    api.linkLoyaltySeller.mockResolvedValueOnce({ sellerId: "seller-42", attributed: 3 });
    renderView();

    await user.click(await screen.findByRole("button", { name: "Link Marketplace seller" }));
    expect(await screen.findByText(/seller-42/)).toBeInTheDocument();

    api.linkLoyaltySeller.mockRejectedValueOnce(Object.assign(new Error("This seller is already linked to another account."), { status: 409 }));
    await user.click(screen.getByRole("button", { name: "Link Marketplace seller" }));
    await waitFor(() => expect(screen.getByText("This seller is already linked to another account.")).toBeInTheDocument());
  });

  it("tells the user to set the payout wallet first when the Marketplace has no pinned node key (TC-FR90-07)", async () => {
    const user = userEvent.setup();
    const message = "Set this installation's Marketplace payout wallet first: the seller link is signed with the same node key.";
    api.linkLoyaltySeller.mockRejectedValueOnce(Object.assign(new Error(message), { status: 409, errorCode: "loyalty_payout_wallet_required" }));
    renderView();

    await user.click(await screen.findByRole("button", { name: "Link Marketplace seller" }));

    expect(await screen.findByRole("status")).toHaveTextContent(message);
  });

  it("shows listings, sales and the seller milestone as open, with their LP (FR-179, TC-FR179-01)", async () => {
    const user = userEvent.setup();
    api.linkLoyaltySeller.mockResolvedValueOnce({ sellerId: "seller-42", attributed: 0 });
    renderView();

    const ways = (await screen.findByRole("heading", { name: "Ways to earn LP" })).parentElement!.parentElement!; // the section's card
    const row = (name: string) => within(ways).getByText(name, { selector: "span.font-medium" }).closest("li")!;
    await waitFor(() => expect(within(row("Uptime")).getByText("44 LP")).toBeInTheDocument());
    for (const name of ["Listings", "Sales", "Seller milestone"]) {
      expect(within(row(name)).queryByText("Not open yet")).not.toBeInTheDocument();
      expect(within(row(name)).getByText("0 LP")).toBeInTheDocument();
    }
    expect(within(ways).queryByText("Not open yet")).not.toBeInTheDocument();
    expect(within(row("Sales")).getByText("Each paid data sale on the Marketplace, by the amount paid, excluding tax.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Link Marketplace seller" }));
    expect(await screen.findByText("Linked Marketplace seller seller-42. Its listings and sales now earn LP.")).toBeInTheDocument();
  });

  it("links port forwarding to its setup until it has earned LP (LP-15)", async () => {
    const { unmount } = renderView();

    const link = await screen.findByRole("link", { name: "Finish setting up" });
    expect(link).toHaveAttribute("href", "/node?view=port");
    unmount();

    api.getLoyaltyEarnings.mockResolvedValue({ ...earnings, totals: { ...earnings.totals, port_forward: 60 } });
    renderView();
    expect((await screen.findAllByText("60 LP")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Finish setting up" })).not.toBeInTheDocument();
  });

  it("never shows a MINIMA value (FR-170)", async () => {
    renderView();
    await screen.findByText("12,480 LP");

    expect(screen.queryByText(/MINIMA/)).not.toBeInTheDocument();
  });
});
