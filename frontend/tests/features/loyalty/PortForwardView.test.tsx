import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../src/components/ToastProvider";
import { AuthContext, type AuthContextValue } from "../../../src/features/auth/hooks";
import { PortForwardView } from "../../../src/features/loyalty/PortForwardView";
import type { PortForwardStatus } from "../../../src/features/loyalty/loyaltyTypes";

const api = vi.hoisted(() => ({
  getPortForward: vi.fn(),
  testPortForward: vi.fn(),
  turnOffPortForward: vi.fn(),
  confirmRouterMismatch: vi.fn(),
}));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);

const failure = (status: number, errorCode?: string) => Object.assign(new Error("refused"), { status, errorCode });

function status(overrides: Partial<PortForwardStatus> = {}): PortForwardStatus {
  return {
    state: "not_set_up",
    port: 9001,
    publicAddress: null,
    bonusLp: 20,
    today: null,
    lastCheckAt: null,
    lostSince: null,
    days: Array.from({ length: 14 }, () => "none"),
    earnedLp: 0,
    localAddress: "192.168.1.23",
    routerAddress: "192.168.1.1",
    setupAddress: null,
    hostKind: null,
    addressChanged: false,
    ...overrides,
  };
}

const working = (overrides: Partial<PortForwardStatus> = {}) =>
  status({
    state: "open",
    publicAddress: "203.0.113.7",
    today: { reachable: 31, needed: 48, total: 96 },
    lastCheckAt: "2026-12-18T10:15:00.000Z",
    days: [...Array.from({ length: 11 }, () => "none" as const), "earned", "missed", "earned"],
    earnedLp: 40,
    setupAddress: "192.168.1.23",
    hostKind: "home",
    ...overrides,
  });

function renderView(role: string = "admin") {
  const auth = { user: { role } } as unknown as AuthContextValue;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter>
      <AuthContext.Provider value={auth}>
        <ToastProvider>{children}</ToastProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
  return render(<PortForwardView />, { wrapper });
}

async function startSetup() {
  const user = userEvent.setup();
  renderView();
  await user.click(await screen.findByRole("button", { name: "Set up port forwarding" }));
  return user;
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.getPortForward.mockResolvedValue(status());
});

describe("PortForwardView before setup", () => {
  it("shows what it earns, how long it takes and what it needs before any setting", async () => {
    renderView();

    expect(await screen.findByText("+20 LP a day")).toBeInTheDocument();
    expect(screen.getByText("About 10 minutes, once")).toBeInTheDocument();
    expect(screen.getByText(/router's settings, or your server's firewall/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: /other nodes, your router, this device: Not set up/ })).toBeInTheDocument();
  });

  it("says the bonus is not switched on yet rather than +0 LP", async () => {
    api.getPortForward.mockResolvedValue(status({ bonusLp: 0 }));
    renderView();

    expect(await screen.findByText("Bonus not switched on yet")).toBeInTheDocument();
    expect(screen.queryByText(/\+0/)).not.toBeInTheDocument();
  });

  it("lets only an admin start the setup", async () => {
    renderView("viewer");

    expect(await screen.findByRole("button", { name: "Set up port forwarding" })).toBeDisabled();
    expect(screen.getByText("Only an admin can set this up.")).toBeInTheDocument();
  });

  it("shows the LP-06 message when Loyalty Points are not switched on or Integritas is not connected", async () => {
    api.getPortForward.mockRejectedValue(failure(404, "loyalty_not_enabled"));
    const { unmount } = renderView();
    expect(await screen.findByText("Not switched on yet")).toBeInTheDocument();
    unmount();

    api.getPortForward.mockRejectedValue(failure(409, "integritas_not_connected"));
    renderView();
    expect(await screen.findByRole("link", { name: "Connect Integritas to start earning" })).toBeInTheDocument();
  });

  it("shows an error state with a retry when the backend cannot be reached", async () => {
    api.getPortForward.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(status());
    const user = userEvent.setup();
    renderView();

    expect(await screen.findByText("Edge Studio couldn't reach the backend service. It may be restarting.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Try again|Retry/ }));
    expect(await screen.findByRole("button", { name: "Set up port forwarding" })).toBeInTheDocument();
  });

  it("fills the page width so the side-by-side layouts can apply", async () => {
    const { container } = renderView();
    await screen.findByRole("button", { name: "Set up port forwarding" });
    expect(container.querySelector(".\\@container")).toHaveClass("w-full");
  });
});

describe("PortForwardView setup steps", () => {
  it("guides through four steps at home with the addresses filled in", async () => {
    const user = await startSetup();

    expect(screen.getByRole("heading", { name: "Step 1 of 4: Check" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "At home" })).toBeChecked();
    expect(screen.getByText("192.168.1.23")).toBeInTheDocument();
    expect(screen.getByText("192.168.1.1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Step 2 of 4: Open your router" })).toBeInTheDocument();
    const routerLink = screen.getByRole("link", { name: "Open router settings" });
    expect(routerLink).toHaveAttribute("href", "http://192.168.1.1");
    expect(routerLink).toHaveAttribute("target", "_blank");
    expect(routerLink).toHaveAttribute("rel", "noopener noreferrer");

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Step 3 of 4: Add the rule" })).toBeInTheDocument();
    expect(screen.getByText("Open only 9001. Do not forward any other port.")).toBeInTheDocument();
    // Name, protocol, external port, internal port and device address can each be copied.
    expect(screen.getAllByRole("button", { name: "Copy to clipboard" })).toHaveLength(5);

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Step 4 of 4: Test" })).toBeInTheDocument();
    const steps = within(screen.getByRole("list", { name: "Setup steps" })).getAllByRole("listitem");
    expect(steps[3]).toHaveAttribute("aria-current", "step");
    expect(steps[0]).toHaveTextContent("(done)");
  });

  it("has three steps and no router on a rented server", async () => {
    const user = await startSetup();

    await user.click(screen.getByRole("radio", { name: "Rented server" }));
    expect(screen.getByRole("heading", { name: "Step 1 of 3: Check" })).toBeInTheDocument();
    expect(screen.queryByText("Your router's address")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Step 2 of 3: Add the rule" })).toBeInTheDocument();
    expect(screen.getByText("sudo ufw allow 9001/tcp")).toBeInTheDocument();
  });

  it("cannot test until the owner agrees to the public IP address being stored", async () => {
    api.testPortForward.mockResolvedValue({ result: "open", state: "checking" });
    const user = await startSetup();
    for (let i = 0; i < 3; i++) await user.click(screen.getByRole("button", { name: "Next" }));

    const testButton = screen.getByRole("button", { name: "Test port 9001" });
    expect(testButton).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: /stores the public IP address/ }));
    await user.click(testButton);

    expect(api.testPortForward).toHaveBeenCalledWith("home");
    await waitFor(() => expect(api.getPortForward).toHaveBeenCalledTimes(2));
  });

  it("lists the causes in order of likelihood when the port is closed, each with one action", async () => {
    api.testPortForward.mockResolvedValue({ result: "closed", state: "not_set_up" });
    api.confirmRouterMismatch.mockResolvedValue(status({ state: "not_possible" }));
    const user = await startSetup();
    for (let i = 0; i < 3; i++) await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("checkbox", { name: /stores the public IP address/ }));
    await user.click(screen.getByRole("button", { name: "Test port 9001" }));

    expect(await screen.findByText("Port 9001 is not reachable yet. The most likely causes first:")).toBeInTheDocument();
    const causes = screen.getAllByRole("listitem").filter((item) => item.closest("ol")?.getAttribute("aria-label") !== "Setup steps");
    expect(causes.map((cause) => cause.querySelector("p")?.textContent)).toEqual([
      "The rule is not saved yet",
      "The rule points to another device",
      "The router needs a moment",
      "Your provider doesn't allow it",
    ]);

    await user.click(screen.getByRole("button", { name: "My router shows a different address" }));
    expect(api.confirmRouterMismatch).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Check the rule" }));
    expect(screen.getByRole("heading", { name: "Step 3 of 4: Add the rule" })).toBeInTheDocument();
  });

  it("shows the refusal when the test cannot run", async () => {
    api.testPortForward.mockRejectedValue(new Error("Too many tests. Try again later."));
    const user = await startSetup();
    for (let i = 0; i < 3; i++) await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("checkbox", { name: /stores the public IP address/ }));
    await user.click(screen.getByRole("button", { name: "Test port 9001" }));

    expect(await screen.findByText("Too many tests. Try again later.")).toBeInTheDocument();
  });
});

describe("PortForwardView after setup", () => {
  it("reads naturally when the bonus is not switched on yet", async () => {
    api.getPortForward.mockResolvedValue(working({ bonusLp: 0 }));
    renderView();

    expect(await screen.findByText("The LP bonus isn't switched on yet. Port forwarding still lets other Minima nodes reach this device.")).toBeInTheDocument();
    expect(screen.queryByText(/Bonus not switched on yet while/)).not.toBeInTheDocument();
  });

  it("shows the state as text, today's progress in words and the last 14 days without colour alone", async () => {
    api.getPortForward.mockResolvedValue(working());
    renderView();

    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Other Minima nodes can reach this device/ })).toBeInTheDocument();
    expect(screen.getByText("64% of the way to +20 LP")).toBeInTheDocument();
    expect(screen.getByText(/31 of the 48 checks needed/)).toBeInTheDocument();
    const days = within(screen.getByRole("list", { name: "Last 14 days" })).getAllByRole("listitem");
    expect(days).toHaveLength(14);
    expect(days[13]).toHaveTextContent("bonus earned");
    expect(days[12]).toHaveTextContent("missed");
    expect(days[0]).toHaveTextContent("no checks");
    expect(screen.getByText("Earned so far: 40 LP")).toBeInTheDocument();
  });

  it("says when the device got a new address and shows it", async () => {
    api.getPortForward.mockResolvedValue(working({ localAddress: "192.168.1.40", addressChanged: true }));
    renderView();

    expect(await screen.findByRole("heading", { name: "This device has a new address" })).toBeInTheDocument();
    expect(screen.getByText(/changed from 192.168.1.23 to 192.168.1.40/)).toBeInTheDocument();
  });

  it("lists causes when the port stopped answering", async () => {
    api.getPortForward.mockResolvedValue(working({ state: "lost", lostSince: "2026-12-18T09:00:00.000Z" }));
    renderView();

    expect(await screen.findByText("Lost today")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Port 9001 is not reachable" })).toBeInTheDocument();
    expect(screen.getByText("The rule is not saved yet")).toBeInTheDocument();
  });

  it("says the provider doesn't allow it, with a message to send, and that daily LP is not affected", async () => {
    api.getPortForward.mockResolvedValue(working({ state: "not_possible" }));
    renderView();

    expect(await screen.findByRole("heading", { name: "Your provider doesn't allow it" })).toBeInTheDocument();
    expect(screen.getByText("Your normal daily LP is not affected.")).toBeInTheDocument();
    expect(screen.getByText(/public IPv4 address so that I can open TCP port 9001|public IPv4 address, so that I can open TCP port 9001/)).toBeInTheDocument();
  });

  it("turns off under Address and settings with the exact copy", async () => {
    api.getPortForward.mockResolvedValue(working());
    api.turnOffPortForward.mockResolvedValue({ state: "not_set_up" });
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByText("Address and settings"));
    expect(screen.getByText("Turning it off stops the bonus and deletes your stored IP address. Remove the rule from your router too.")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.7")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Turn off" }));

    expect(api.turnOffPortForward).toHaveBeenCalled();
    await waitFor(() => expect(api.getPortForward).toHaveBeenCalledTimes(2));
  });

  it("tests again with the stored host kind", async () => {
    api.getPortForward.mockResolvedValue(working({ hostKind: "server" }));
    api.testPortForward.mockResolvedValue({ result: "open", state: "open" });
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole("button", { name: "Test again" }));

    expect(api.testPortForward).toHaveBeenCalledWith("server");
    expect(await screen.findByText("It works. Other Minima nodes can reach this device.")).toBeInTheDocument();
  });

  it("is read-only for anyone but an admin", async () => {
    api.getPortForward.mockResolvedValue(working());
    renderView("viewer");

    await screen.findByText("Active");
    expect(screen.queryByRole("button", { name: "Test again" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Turn off", hidden: true })).toBeDisabled();
  });
});
