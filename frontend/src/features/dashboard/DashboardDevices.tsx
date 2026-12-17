import { useEffect, useState } from "react";
import type { Status } from "../../app/types";
import { MinimaIcon } from "../../components/MinimaIcon";
import { ErrorAlert } from "../../components/patterns/ErrorAlert";
import { MetricBody, MetricCard } from "../../components/patterns/MetricCard";
import { WalletLoyaltyCard } from "../loyalty/WalletLoyaltyCard";
import { formatMinimaAmount } from "../../lib/format";
import { getDeviceStatus } from "../status/statusApi";
import { publishNodeState } from "../minima/nodeStateStore";
import type { DeviceNodeState, DeviceStatus } from "../status/statusTypes";
import { getWalletStatus } from "../wallet/walletApi";
import type { WalletStatus } from "../wallet/walletTypes";
import { getCachedJson } from "../../lib/api";

const DASHBOARD_POLL_INTERVAL_MS = 30_000;
const STATUS_RESTARTING_INTERVAL_MS = 3_000;

function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

function pct(used: number, total: number) {
  return `${Math.round((used / total) * 100)}%`;
}

// Local for now — extract to statusDisplay.ts (or similar) if Minima / another surface needs the same maps.
function deviceNodeStatus(state: DeviceNodeState): Status {
  if (state === "running") return "success";
  if (state === "error") return "error";
  if (state === "stopped") return "warning";
  return "neutral"; // restarting | unknown
}

function integritasConnectionStatus(connected: boolean | null): Status {
  if (connected === null) return "neutral";
  return connected ? "success" : "warning";
}

export function DashboardDevices() {
  const [status, setStatus] = useState(() => getCachedJson<DeviceStatus>("/api/status"));
  const [statusLoading, setStatusLoading] = useState(() => !getCachedJson("/api/status"));
  const [statusError, setStatusError] = useState(false);
  const [walletBalance, setWalletBalance] = useState(() => getCachedJson<WalletStatus>("/api/wallet")?.tokens.find((token) => token.isNative)?.confirmed ?? null);
  const [walletLoading, setWalletLoading] = useState(() => !getCachedJson("/api/wallet"));

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    // Wallet balance is only meaningful when the node can actually answer RPC calls,
    // so fetch it in lockstep with node status instead of on its own independent timer —
    // otherwise the two drift out of sync (e.g. wallet still shows a pre-restart balance
    // after the node status has already flipped to "restarting").
    const tick = () => {
      getDeviceStatus()
        .then((nextStatus) => {
          if (cancelled) return;
          setStatus(nextStatus);
          setStatusLoading(false);
          setStatusError(false);

          if (nextStatus.node.state !== "unknown") {
            publishNodeState({ state: nextStatus.node.state, checkedAt: nextStatus.node.lastCheckedAt ?? new Date().toISOString() });
          }
          const nodeRestarting = nextStatus.node.state === "restarting" || nextStatus.node.state === "starting";
          if (nodeRestarting || nextStatus.node.state === "stopped" || nextStatus.node.state === "error") {
            setWalletLoading(nodeRestarting);
            setWalletBalance(null);
            timer = window.setTimeout(
              tick,
              nodeRestarting ? STATUS_RESTARTING_INTERVAL_MS : DASHBOARD_POLL_INTERVAL_MS,
            );
            return;
          }

          getWalletStatus()
            .then((ws) => {
              if (cancelled) return;
              const native = ws.tokens.find((t) => t.isNative);
              setWalletBalance(native?.confirmed ?? "0");
            })
            .catch(() => {
              if (cancelled) return;
              setWalletBalance(null);
            })
            .finally(() => {
              if (cancelled) return;
              setWalletLoading(false);
              timer = window.setTimeout(tick, DASHBOARD_POLL_INTERVAL_MS);
            });
        })
        .catch(() => {
          if (cancelled) return;
          setStatusLoading(false);
          setStatusError(true);
          setWalletLoading(false);
          timer = window.setTimeout(tick, DASHBOARD_POLL_INTERVAL_MS);
        });
    };
    tick();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const device = status?.device ?? null;
  const app = status?.app ?? null;
  const node = status?.node ?? null;
  const nodeRestarting = node?.state === "restarting" || node?.state === "starting";
  const cpuPct = device ? `${Math.round((device.loadAvg[0] / device.cpuCount) * 100)}%` : null;
  const diskValue = device ? (device.disk ? formatBytes(device.disk.usedBytes) : "N/A") : null;
  const diskDescription = device
    ? device.disk
      ? `of ${formatBytes(device.disk.totalBytes)} · ${pct(device.disk.usedBytes, device.disk.totalBytes)} used`
      : "/data unavailable"
    : undefined;
  const walletUnavailable = nodeRestarting || walletBalance === null;
  // The banner above already carries the failure; unavailable metrics stay neutral so one
  // outage doesn't render as seven separate errors.
  const unavailableStatus: Status = "neutral";

  return (
    <>
      {statusError ? (
        <ErrorAlert title="Device status couldn't be loaded" className="w-full max-w-none!">
          Some Dashboard metrics may be unavailable or out of date. We'll try again automatically.
        </ErrorAlert>
      ) : null}
      <div className="@container w-full">
        <div className="gap-detail-close grid w-full grid-cols-1 @2xl:grid-cols-2 @3xl:grid-cols-3">
          <WalletLoyaltyCard
            wallet={
              <MetricBody
                label="Wallet balance"
                icon={<MinimaIcon size={20} />}
                loading={walletLoading && !nodeRestarting}
                value={
                  walletUnavailable ? (
                    "Unavailable"
                  ) : (
                    <span className="block min-w-0 truncate" title={walletBalance ?? undefined}>
                      {formatMinimaAmount(walletBalance!)}
                    </span>
                  )
                }
                description="Primary wallet"
                status={walletUnavailable ? unavailableStatus : "neutral"}
              />
            }
          />
          <MetricCard
            label="Node status"
            loading={statusLoading}
            value={node ? node.state.charAt(0).toUpperCase() + node.state.slice(1) : "Unavailable"}
            description="Minima node"
            status={node ? deviceNodeStatus(node.state) : unavailableStatus}
          />
          <MetricCard
            label="Integritas API"
            loading={statusLoading}
            value={
              !app
                ? "Unavailable"
                : app.integritasConnected === null
                  ? "Not configured"
                  : app.integritasConnected
                    ? "Connected"
                    : "Unreachable"
            }
            description="API connection"
            status={app ? integritasConnectionStatus(app.integritasConnected) : unavailableStatus}
          />
          <MetricCard
            label="Device"
            loading={statusLoading}
            value={device?.hostname ?? "Unavailable"}
            description={device ? `${device.platform} · ${device.arch}` : undefined}
            status={device ? "neutral" : unavailableStatus}
          />
          <MetricCard
            label="Device CPU"
            loading={statusLoading}
            value={cpuPct ?? "Unavailable"}
            description={
              device
                ? `${device.cpuCount}-core · ${device.loadAvg[0].toFixed(2)} 1m avg`
                : undefined
            }
            status={device ? "neutral" : unavailableStatus}
          />
          <MetricCard
            label="Device Memory"
            loading={statusLoading}
            value={device ? formatBytes(device.memory.usedBytes) : "Unavailable"}
            description={
              device
                ? `of ${formatBytes(device.memory.totalBytes)} · ${pct(device.memory.usedBytes, device.memory.totalBytes)} used`
                : undefined
            }
            status={device ? "neutral" : unavailableStatus}
          />
          <MetricCard
            label="Device Disk"
            loading={statusLoading}
            value={diskValue ?? "Unavailable"}
            description={diskDescription}
            status={device ? "neutral" : unavailableStatus}
          />
        </div>
      </div>
    </>
  );
}
