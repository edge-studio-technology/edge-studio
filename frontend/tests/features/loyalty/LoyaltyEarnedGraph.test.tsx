import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LoyaltyEarnedGraph } from "../../../src/features/loyalty/LoyaltyEarnedGraph";
import type { LoyaltyEarnings } from "../../../src/features/loyalty/loyaltyTypes";

const earnings: LoyaltyEarnings = {
  range: "7d",
  unit: "day",
  buckets: [
    { start: "2026-12-16", bySource: { uptime: 20, welcome: 100 } },
    { start: "2026-12-17", bySource: { uptime: 30 } },
  ],
  totals: { uptime: 50, welcome: 100 },
};

describe("LoyaltyEarnedGraph", () => {
  it("centres each axis label on its line, which sits at the label's bottom edge", () => {
    const { container } = render(<LoyaltyEarnedGraph earnings={earnings} />);

    const labels = container.querySelectorAll("[aria-hidden] > span[style*='bottom']");
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label).toHaveClass("translate-y-1/2");
      expect(label).not.toHaveClass("-translate-y-1/2");
    }
  });

  it("lists each source with its share and LP in the By source table", () => {
    render(<LoyaltyEarnedGraph earnings={earnings} />);

    const uptime = screen.getByRole("checkbox", { name: /Uptime/ });
    expect(uptime).toBeChecked();
    expect(screen.getByText("33%")).toBeInTheDocument();
    expect(screen.getByText("67%")).toBeInTheDocument();
  });

  it("hides a source when unticked, but never the last visible one", async () => {
    const user = userEvent.setup();
    render(<LoyaltyEarnedGraph earnings={earnings} />);

    await user.click(screen.getByRole("checkbox", { name: /Welcome bonus/ }));
    expect(screen.getByRole("checkbox", { name: /Welcome bonus/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Uptime/ })).toBeDisabled();
  });

  it("describes a column on hover and with the arrow keys", () => {
    render(<LoyaltyEarnedGraph earnings={earnings} />);
    const graph = screen.getByRole("group", { name: /LP earned per day/ });

    fireEvent.focus(graph);
    fireEvent.keyDown(graph, { key: "ArrowRight" });

    expect(screen.getByText(/17 Dec 2026: 30 LP/)).toBeInTheDocument();
  });

  it("shows the same numbers as a table", async () => {
    const user = userEvent.setup();
    render(<LoyaltyEarnedGraph earnings={earnings} />);

    await user.click(screen.getByRole("button", { name: "Show as a table" }));

    const table = screen.getByRole("table", { name: "LP earned" });
    expect(table).toHaveTextContent("16 Dec 2026");
    expect(table).toHaveTextContent("120 LP");
  });
});
