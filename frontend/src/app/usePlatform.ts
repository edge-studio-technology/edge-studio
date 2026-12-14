import { useEffect, useState } from "react";
import { getDataSourceCapabilities } from "../features/data-sources/dataSourcesApi";

export type Platform = "pi" | "desktop";

let platformRequest: Promise<Platform> | null = null;

function loadPlatform() {
  platformRequest ??= getDataSourceCapabilities().then((capabilities) => (capabilities.platform === "desktop" ? "desktop" : "pi"));
  platformRequest.catch(() => {
    platformRequest = null;
  });
  return platformRequest;
}

/** Where this Edge Studio runs: the Raspberry Pi install or the desktop app. Null until the backend has answered. */
export function usePlatform(): Platform | null {
  const [platform, setPlatform] = useState<Platform | null>(null);
  useEffect(() => {
    let active = true;
    loadPlatform().then(
      (loaded) => active && setPlatform(loaded),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);
  return platform;
}

/** Test hook: forgets the cached answer. */
export function resetPlatformCache() {
  platformRequest = null;
}
