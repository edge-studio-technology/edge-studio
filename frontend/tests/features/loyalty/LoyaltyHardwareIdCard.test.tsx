import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "../../../src/features/auth/hooks";
import { LoyaltyHardwareIdCard } from "../../../src/features/loyalty/LoyaltyHardwareIdCard";

const api = vi.hoisted(() => ({ getJson: vi.fn(), postJson: vi.fn() }));
vi.mock("../../../src/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

function renderCard(role: string | null = "admin") {
  const auth = { user: role ? { role } : null } as unknown as AuthContextValue;
  const wrapper = ({ children }: { children: ReactNode }) => <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
  return render(<LoyaltyHardwareIdCard />, { wrapper });
}

beforeEach(() => {
  api.getJson.mockReset();
  api.postJson.mockReset();
  api.getJson.mockResolvedValue({ enabled: false, supported: true });
});

describe("LoyaltyHardwareIdCard (FR-148 consent)", () => {
  it("shows the switch off by default with the privacy explanation", async () => {
    renderCard();

    const toggle = await screen.findByRole("switch", { name: /Send hardware identifier with check-ins/ });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    expect(screen.getByText(/keyed fingerprint/)).toBeInTheDocument();
    expect(api.getJson).toHaveBeenCalledWith("/api/loyalty/hardware-id");
  });

  it("lets an admin turn it on and shows the saved state", async () => {
    api.postJson.mockResolvedValue({ enabled: true, supported: true });
    renderCard();

    await userEvent.click(await screen.findByRole("switch"));

    expect(api.postJson).toHaveBeenCalledWith("/api/loyalty/hardware-id", { enabled: true });
    await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
  });

  it("keeps the old state and says so when saving fails", async () => {
    api.postJson.mockRejectedValue(new Error("Host agent unreachable"));
    renderCard();

    await userEvent.click(await screen.findByRole("switch"));

    expect(await screen.findByText("Host agent unreachable")).toBeInTheDocument();
    expect(screen.getByRole("switch")).not.toBeChecked();
  });

  it("is read-only for anyone but an admin", async () => {
    renderCard("viewer");

    expect(await screen.findByRole("switch")).toBeDisabled();
    expect(screen.getByText("Only an admin can change this.")).toBeInTheDocument();
  });

  it("is disabled where there is no host agent, such as the desktop edition", async () => {
    api.getJson.mockResolvedValue({ enabled: false, supported: false });
    renderCard();

    expect(await screen.findByRole("switch")).toBeDisabled();
    expect(screen.getByText(/needs the Raspberry Pi host agent/)).toBeInTheDocument();
  });

  it("offers a retry when the setting cannot be loaded", async () => {
    api.getJson.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderCard();

    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("switch")).toBeInTheDocument();
  });
});
