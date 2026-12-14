import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetPlatformCache, usePlatform } from "../../src/app/usePlatform";

const getDataSourceCapabilities = vi.fn();
vi.mock("../../src/features/data-sources/dataSourcesApi", () => ({
  getDataSourceCapabilities: () => getDataSourceCapabilities(),
}));

beforeEach(() => {
  resetPlatformCache();
  getDataSourceCapabilities.mockReset();
});

describe("usePlatform", () => {
  it("reports the desktop app, asking the backend once", async () => {
    getDataSourceCapabilities.mockResolvedValue({ platform: "desktop" });
    const first = renderHook(() => usePlatform());
    expect(first.result.current).toBeNull();
    await waitFor(() => expect(first.result.current).toBe("desktop"));

    const second = renderHook(() => usePlatform());
    await waitFor(() => expect(second.result.current).toBe("desktop"));
    expect(getDataSourceCapabilities).toHaveBeenCalledTimes(1);
  });

  it("treats anything else as the Pi", async () => {
    getDataSourceCapabilities.mockResolvedValue({});
    const { result } = renderHook(() => usePlatform());
    await waitFor(() => expect(result.current).toBe("pi"));
  });

  it("stays unknown when the request fails, and asks again next time", async () => {
    getDataSourceCapabilities.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ platform: "pi" });
    const first = renderHook(() => usePlatform());
    await waitFor(() => expect(getDataSourceCapabilities).toHaveBeenCalledTimes(1));
    expect(first.result.current).toBeNull();

    const second = renderHook(() => usePlatform());
    await waitFor(() => expect(second.result.current).toBe("pi"));
  });
});
