import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { publishNodeState, resetNodeStateStore, useLatestNodeState } from "../../../src/features/minima/nodeStateStore";

beforeEach(() => resetNodeStateStore());

describe("nodeStateStore", () => {
  it("shares the newest node state with every subscriber", () => {
    const { result } = renderHook(() => useLatestNodeState());
    expect(result.current).toBeNull();

    act(() => publishNodeState({ state: "starting", checkedAt: "2026-12-14T12:00:00.000Z" }));
    expect(result.current?.state).toBe("starting");
    act(() => publishNodeState({ state: "running", checkedAt: "2026-12-14T12:00:05.000Z" }));
    expect(result.current?.state).toBe("running");
  });

  it("keeps the last known resync flag when a poll does not report resyncs", () => {
    const { result } = renderHook(() => useLatestNodeState());
    act(() => publishNodeState({ state: "restarting", checkedAt: "2026-12-14T12:00:00.000Z", resyncing: true }));
    act(() => publishNodeState({ state: "restarting", checkedAt: "2026-12-14T12:00:05.000Z" }));
    expect(result.current?.resyncing).toBe(true);
    act(() => publishNodeState({ state: "running", checkedAt: "2026-12-14T12:00:10.000Z", resyncing: false }));
    expect(result.current?.resyncing).toBe(false);
  });

  it("ignores an answer older than the one already shown", () => {
    const { result } = renderHook(() => useLatestNodeState());
    act(() => publishNodeState({ state: "running", checkedAt: "2026-12-14T12:00:05.000Z" }));
    act(() => publishNodeState({ state: "error", checkedAt: "2026-12-14T12:00:00.000Z" }));
    expect(result.current?.state).toBe("running");
  });
});
