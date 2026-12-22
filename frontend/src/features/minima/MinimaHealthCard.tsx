import { Terminal } from "lucide-react";
import type { MinimaNodeStatus, MinimaResyncSummary } from "../../app/types";
import { JsonPreview } from "../../components/patterns/JsonPreview";
import { ErrorAlert } from "../../components/patterns/ErrorAlert";
import { LoadingDots } from "../../components/ui/LoadingDots";
import { ErrorText } from "../../components/ui/ErrorText";
import { formatBlockAge } from "./minimaFormat";
import { hasDisplayMetrics, isNodeComingUp, shouldShowMinimaRpcError, WAITING_FOR_NODE } from "./minimaStatusDisplay";
import { MinimaStatCell, MinimaStatGrid } from "./MinimaStatCell";
import { formatLocalTime } from "../../lib/time";

export function MinimaHealthCard({
  status,
  loading,
  refreshing,
  resync,
}: {
  status: MinimaNodeStatus | null;
  loading: boolean;
  refreshing: boolean;
  resync?: MinimaResyncSummary | null;
}) {
  const effectiveStatus = refreshing ? null : status;
  const effectiveLoading = loading || refreshing;
  const comingUp = isNodeComingUp(effectiveStatus);
  const outdated = !!effectiveStatus && !effectiveStatus.rpc.ok && hasDisplayMetrics(effectiveStatus);
  const missing = effectiveLoading ? <LoadingDots /> : comingUp ? WAITING_FOR_NODE : "—";

  const memoryLabel = effectiveStatus?.node.memoryRam ?? missing;
  const peerLabel =
    effectiveStatus?.health.peerCount != null ? (
      String(effectiveStatus.health.peerCount)
    ) : (
      missing
    );
  const blockAgeLabel =
    effectiveStatus?.sync.blockAgeSeconds != null ? (
      formatBlockAge(effectiveStatus.sync.blockAgeSeconds)
    ) : effectiveStatus?.sync.blockTime ? (
      formatLocalTime(effectiveStatus.sync.blockTime)
    ) : (
      missing
    );
  const currentBlockLabel =
    effectiveStatus?.sync.block != null ? (
      String(effectiveStatus.sync.block)
    ) : (
      missing
    );

  const monitoring = effectiveStatus?.monitoring;

  const footer = (
    <>
      {status && !status.rpc.ok && (outdated || !comingUp) ? (
        <p className="type-meta text-text-tertiary m-0">
          {comingUp ? "Last updated" : "RPC unavailable · Metrics last observed"}{" "}
          {formatLocalTime(status.metricsObservedAt ?? status.checkedAt)}.
        </p>
      ) : null}
      {shouldShowMinimaRpcError(effectiveStatus) && (
        <ErrorText className="mb-2">{effectiveStatus?.rpc.error}</ErrorText>
      )}
      <JsonPreview
        value={effectiveStatus?.rpc.raw}
        label="View RPC debug"
        variant="button"
        className="w-full"
        icon={<Terminal size={16} />}
        disabled={effectiveStatus?.rpc.raw === undefined}
      />
    </>
  );

return (
  <div className="flex h-full min-w-0 flex-col gap-4">
    {!resync?.busy && monitoring?.stallDetected && (
      <ErrorAlert status="warning" title="Chain stall detected">
        Last block is older than {monitoring.stallThresholdSeconds}s.
        {monitoring.autoResyncEnabled
          ? monitoring.lastAutoResyncAt
            ? ` Last auto-resync: ${formatLocalTime(monitoring.lastAutoResyncAt)} (${monitoring.lastAutoResyncResult ?? "no details"}).`
            : " Auto-resync is enabled; the backend poller will attempt resync when cooldown allows."
          : " Consider a manual Megammr resync or check peer connectivity."}
      </ErrorAlert>
    )}

      <div className="min-h-0 flex-1">
        <MinimaStatGrid title="Node health" footer={footer}>
          <MinimaStatCell label="Node memory" value={memoryLabel} outdated={outdated} />
          <MinimaStatCell label="Active peers" value={peerLabel} outdated={outdated} />
          <MinimaStatCell label="Last block" value={blockAgeLabel} outdated={outdated} />
          <MinimaStatCell label="Current block" value={currentBlockLabel} outdated={outdated} />
        </MinimaStatGrid>
      </div>
    </div>
  );
}
