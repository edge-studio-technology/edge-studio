import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MinimaNodeState, MinimaNodeStatus, MinimaResyncSummary, MinimaSyncStatus } from "../../../src/app/types";
import { MinimaStatusBanner } from "../../../src/features/minima/MinimaStatusBanner";
import { resyncOperation } from "../../helpers/minimaResync";

function status(state: MinimaNodeState, sync: MinimaSyncStatus = "active") {
  return { state, sync: { status: sync } } as MinimaNodeStatus;
}

function renderBanner(node: MinimaNodeStatus | null, resync: MinimaResyncSummary | null = null, restarting = false) {
  const onViewProgress = vi.fn();
  const view = render(<MinimaStatusBanner status={node} resync={resync} restarting={restarting} onViewProgress={onViewProgress} />);
  return { ...view, onViewProgress };
}

describe("MinimaStatusBanner", () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ["starting", status("starting"), "Minima node is starting"],
    ["restarting", status("restarting"), "Minima node is restarting"],
    ["catching up", status("running", "syncing"), "Minima node is syncing with the network"],
  ])("says when the node is %s", (_name, node, title) => {
    renderBanner(node);
    expect(screen.getByText(title)).toBeInTheDocument();
  });

  it.each([
    ["no status yet", null],
    ["a synced node", status("running")],
    ["a stopped node", status("stopped")],
    ["a failed node", status("error")],
  ])("shows nothing for %s", (_name, node) => {
    expect(renderBanner(node).container).toBeEmptyDOMElement();
  });

  it("says the node is restarting as soon as a restart is requested", () => {
    renderBanner(status("running"), null, true);
    expect(screen.getByText("Minima node is restarting")).toBeInTheDocument();
  });

  it("shows a running resync over the restart it causes, with a link to its progress", async () => {
    const { onViewProgress } = renderBanner(status("restarting"), resyncOperation());
    expect(screen.getByText("Minima node is resyncing")).toBeInTheDocument();
    expect(screen.queryByText("Minima node is restarting")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "View progress" }));
    expect(onViewProgress).toHaveBeenCalledOnce();
  });

  it("shows nothing for a completed resync, or a failed one the node recovered from", () => {
    const done = { busy: false, recovered: true };
    expect(renderBanner(status("running"), resyncOperation({ ...done, phase: "completed", outcome: "completed" })).container).toBeEmptyDOMElement();
    expect(renderBanner(status("running"), resyncOperation({ ...done, phase: "unconfirmed", outcome: "unconfirmed" })).container).toBeEmptyDOMElement();
  });

  it("keeps a failed resync visible until dismissed, and remembers the dismissal for that resync only", async () => {
    const failed = resyncOperation({ busy: false, phase: "failed", outcome: "failed" });
    const first = renderBanner(status("running"), failed);
    expect(screen.getByText("The last resync failed")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();

    const second = renderBanner(status("running"), failed);
    expect(second.container).toBeEmptyDOMElement();
    second.unmount();

    renderBanner(status("running"), { ...failed, id: "resync-next" });
    expect(screen.getByText("The last resync failed")).toBeInTheDocument();
  });

  it("cannot dismiss an unconfirmed resync while node actions are still paused", () => {
    renderBanner(status("restarting"), resyncOperation({ phase: "unconfirmed", outcome: "unconfirmed" }));
    expect(screen.getByText("The last resync could not be confirmed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
  });
});
