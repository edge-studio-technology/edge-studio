import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WalletLoyaltyCard } from "../../../src/features/loyalty/WalletLoyaltyCard";
import { loyaltySummary } from "./loyaltyFixtures";

const api = vi.hoisted(() => ({ getLoyaltySummary: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);

const failure = (status: number, errorCode?: string) => Object.assign(new Error("refused"), { status, errorCode });

function renderCard() {
  return render(
    <MemoryRouter>
      <WalletLoyaltyCard wallet={<p>Wallet balance 12.5</p>} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.getLoyaltySummary.mockReset();
  api.getLoyaltySummary.mockResolvedValue(loyaltySummary());
});

describe("WalletLoyaltyCard", () => {
  it("shows the wallet and the available LP with its status line and a link to Rewards (TC-FR164-01)", async () => {
    api.getLoyaltySummary.mockResolvedValue(loyaltySummary());

    renderCard();

    expect(screen.getByText("Wallet balance 12.5")).toBeInTheDocument();
    expect(await screen.findByText("12,480 LP")).toBeInTheDocument();
    expect(screen.getByText("340 LP pending")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View rewards" })).toHaveAttribute("href", "/node?view=rewards");
  });

  it.each([
    [404, "loyalty_not_enabled", "Not on yet"],
    [409, "integritas_not_connected", "Not connected"],
    [503, "integritas_unavailable", "Unavailable"],
  ] as const)("replaces the number with its own message for a %i", async (status, errorCode, title) => {
    api.getLoyaltySummary.mockImplementation(async () => {
      throw failure(status, errorCode);
    });

    renderCard();

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText(/\d LP/)).not.toBeInTheDocument();
  });

  it("offers how to earn instead of a number when there is no account yet", async () => {
    api.getLoyaltySummary.mockResolvedValue(loyaltySummary({ hasAccount: false, balance: { available: 0, pending: 0, held: 0 } }));

    renderCard();

    expect(await screen.findByRole("link", { name: "See how to earn" })).toBeInTheDocument();
    expect(screen.queryByText(/\d LP/)).not.toBeInTheDocument();
  });

  it("refreshes every 60 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getLoyaltySummary.mockResolvedValue(loyaltySummary());
    renderCard();
    await screen.findByText("12,480 LP");

    await vi.advanceTimersByTimeAsync(60_000);

    expect(api.getLoyaltySummary).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
