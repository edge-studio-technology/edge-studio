import { useMemo, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { nav } from "../app/nav";
import type { StatusOverview, Tone } from "../app/types";
import { Button } from "./ui/Button";
import { NoticeCard } from "./patterns/NoticeCard";
import { FeedbackModal } from "../features/feedback/FeedbackModal";
import { GuidedTourModal } from "../features/tour/GuidedTourModal";
import { guidedTourSeenSetting } from "../lib/behaviourSettings";
import { AppShellSidebar } from "./AppShellSidebar";
import { ErrorBoundary } from "./ErrorBoundary";
import { useStatusOverviewRefresh } from "../features/status/useStatusOverviewRefresh";
import { useUpdateStatusRefresh } from "../features/update/useUpdateStatusRefresh";
import { StatusBar, type StatusBarItem } from "./StatusBar";
import { usePlatform } from "../app/usePlatform";
import { useMinimaStatusRefresh } from "../features/minima/useMinimaStatusRefresh";
import { useLatestNodeState } from "../features/minima/nodeStateStore";

// Route labels for pages reachable outside the sidebar (`nav`), so the feedback
// modal's "Current page" card doesn't fall back to a raw path segment.
const EXTRA_PAGE_LABELS: Record<string, string> = {
  update: "Software update",
  "workflows/help": "Workflows guide",
};

function findService(overview: StatusOverview | null, name: string) {
  return overview?.services.find((service) => service.name === name);
}

type OverviewService = NonNullable<ReturnType<typeof findService>>;

function serviceDetailMessage(service: OverviewService | undefined, id: string): string {
  if (!service) return "Status has not been checked yet.";
  if (service.ok) return "Last check succeeded.";
  if (id === "integritas") {
    return "Reconnect on the Integritas page to restore the connection.";
  }
  if (service.error) return service.error;
  if (service.status === "error") return "Something went wrong during the last check.";
  return `Current state: ${service.status.replace(/_/g, " ")}.`;
}

const nodeBusyLabels: Record<string, string> = {
  starting: "Node starting",
  restarting: "Node restarting",
  resyncing: "Node resyncing",
};

function statusBarItem({
  id,
  okLabel,
  badLabel,
  pendingLabel,
  service,
  generatedAt,
  refreshError,
}: {
  id: string;
  okLabel: string;
  badLabel: string;
  pendingLabel: string;
  service: OverviewService | undefined;
  generatedAt: string | undefined;
  refreshError: string | null;
}): StatusBarItem {
  const busy = !!service && service.status in nodeBusyLabels;
  const tone: Tone = !service ? "neutral" : busy ? "warn" : service.ok ? "good" : "warn";
  const label = !service ? pendingLabel : service.ok ? okLabel : badLabel;
  const lastUpdatedAt = service?.checkedAt ?? generatedAt;

  const detailBody = (
    <div className="flex flex-col gap-1">
      <p className="m-0">{serviceDetailMessage(service, id)}</p>
      {lastUpdatedAt ? (
        <p className="m-0">Last updated {new Date(lastUpdatedAt).toLocaleTimeString()}</p>
      ) : null}
      {refreshError ? (
        <p className="text-text-warning m-0">Could not refresh — showing last known status.</p>
      ) : null}
    </div>
  );

  return {
    id,
    label,
    tone,
    busy,
    detailTitle: label,
    detailBody,
  };
}

export function AppShell({
  fullBleed = false,
  children,
}: {
  fullBleed?: boolean;
  children: React.ReactNode;
}) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();

  const activeItem = useMemo(
    () => nav.find((navItem) => pathname === `/${navItem.id}`),
    [pathname],
  );

  const { overview, error: statusRefreshError } = useStatusOverviewRefresh();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const tourSeen = useSyncExternalStore(guidedTourSeenSetting.subscribe, guidedTourSeenSetting.get);

  // The top bar shows the newest node state from any poll (this one, the Dashboard or the Minima page).
  useMinimaStatusRefresh(() => undefined, () => undefined);
  const latestNode = useLatestNodeState();
  const overviewMinima = findService(overview, "minima");
  const minimaService: OverviewService | undefined =
    latestNode && (!overviewMinima?.checkedAt || Date.parse(latestNode.checkedAt) >= Date.parse(overviewMinima.checkedAt))
      ? { name: "minima", ok: latestNode.state === "running" && !latestNode.resyncing, status: latestNode.resyncing ? "resyncing" : latestNode.state, checkedAt: latestNode.checkedAt }
      : overviewMinima;
  const backendBuild = (findService(overview, "backend")?.details as { build?: { version: string } | null } | undefined)?.build;
  const integritasService = findService(overview, "integritas");

  // The desktop app has no update agent; its updates come from the installer (ADR 0050).
  const platform = usePlatform();
  const desktop = platform === "desktop";
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  useUpdateStatusRefresh((status) => {
    // update-agent's own self-update runs automatically in the background after
    // a frontend/backend update and isn't something the user needs to act on —
    // counting it here would leave the badge lingering after a successful
    // update while the self-swap is still catching up.
    setUpdateAvailable(
      Boolean(
        status?.services.some((service) => service.service !== "update-agent" && !service.upToDate),
      ),
    );
    setAppVersion(status?.currentVersion ?? null);
    setAvailableVersion(status?.availableVersion ?? null);
  }, { enabled: platform === "pi" });

  const showUpdateNotice =
    !desktop &&
    updateAvailable && availableVersion !== null && availableVersion !== dismissedUpdateVersion;

  const statusItems: StatusBarItem[] = [
    statusBarItem({
      id: "node",
      okLabel: "Node online",
      badLabel: nodeBusyLabels[minimaService?.status ?? ""] ?? "Node offline",
      pendingLabel: "Node",
      service: minimaService,
      generatedAt: overview?.generatedAt,
      refreshError: statusRefreshError,
    }),
    statusBarItem({
      id: "integritas",
      okLabel: "Integritas connected",
      badLabel: "Integritas disconnected",
      pendingLabel: "Integritas",
      service: integritasService,
      generatedAt: overview?.generatedAt,
      refreshError: statusRefreshError,
    }),
  ];

  // Shell is viewport-locked; page content scrolls in `app-shell-main-scroll` so the
  // StatusBar stays outside the scrollbar and doesn't shift when pages gain/lose overflow.
  return (
    <div className="flex h-screen overflow-hidden">
      <AppShellSidebar
        pathname={pathname}
        onFeedback={() => setFeedbackOpen(true)}
        version={appVersion ?? backendBuild?.version ?? null}
        updateNotice={
          showUpdateNotice ? (
            <NoticeCard
              title="Update available"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  className="w-full"
                  onClick={() => navigate("/update")}
                >
                  View update
                </Button>
              }
              onDismiss={() => setDismissedUpdateVersion(availableVersion)}
            >
              {availableVersion === appVersion
                ? `Installation doesn't match ${availableVersion}.`
                : `Version ${availableVersion} is ready to install.`}
            </NoticeCard>
          ) : null
        }
      />

      <main className="relative z-0 flex min-h-0 min-w-0 flex-1 flex-col">
        {!fullBleed && <StatusBar items={statusItems} />}
        <div
          className={
            fullBleed
              ? "app-shell-main-scroll min-h-0 flex-1 overflow-hidden"
              : "app-shell-main-scroll min-h-0 flex-1 overflow-y-auto"
          }
        >
          <ErrorBoundary key={pathname}>{children}</ErrorBoundary>
        </div>
      </main>
      {feedbackOpen && (
        <FeedbackModal
          pagePath={`${pathname}${search}`}
          pageLabel={activeItem?.label ?? EXTRA_PAGE_LABELS[pathname.slice(1)] ?? pathname.slice(1)}
          onClose={() => setFeedbackOpen(false)}
        />
      )}
      {!tourSeen && <GuidedTourModal onClose={() => guidedTourSeenSetting.set(true)} />}
    </div>
  );
}
