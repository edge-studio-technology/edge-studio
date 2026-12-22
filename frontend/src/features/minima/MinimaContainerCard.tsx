import { RotateCcw } from "lucide-react";
import type { MinimaNodeStatus, MinimaResyncSummary } from "../../app/types";
import { resyncPhaseLabel, resyncPhaseTone } from "./minimaResync";
import { Button } from "../../components/ui/Button";
import { LoadingDots } from "../../components/ui/LoadingDots";
import { Pill } from "../../components/ui/Pill";
import { MinimaStatCell, MinimaStatGrid } from "./MinimaStatCell";

function formatContainerMemory(container: MinimaNodeStatus["container"] | undefined) {
  const memory = container?.memory;
  if (!memory?.usage) return null;
  return memory.limit ? `${memory.usage} / ${memory.limit}` : memory.usage;
}

function formatContainerState(state: string | undefined) {
  if (!state) return null;
  return state.charAt(0).toUpperCase() + state.slice(1);
}

export function MinimaContainerCard({
  status,
  loading,
  busy,
  refreshing,
  onRestart,
  resync,
}: {
  status: MinimaNodeStatus | null;
  loading: boolean;
  busy?: boolean;
  refreshing?: boolean;
  onRestart?: () => void;
  resync?: MinimaResyncSummary | null;
}) {
  const container = refreshing ? undefined : status?.container;
  const unavailable = (loading || refreshing) && !container ? <LoadingDots /> : "—";

  const telemetryUnavailable = container?.metricsPending ? <LoadingDots /> : unavailable;
  const cpuLabel = container?.cpuPercent != null ? `${container.cpuPercent}%` : telemetryUnavailable;
  const memoryLabel = formatContainerMemory(container) ?? telemetryUnavailable;
  const stateLabel = formatContainerState(container?.state) ?? unavailable;
  const runtimeLabel = container?.status ?? unavailable;

  const restartingHint = refreshing && !resync?.busy ? <p className="type-meta text-text-tertiary m-0">This can take a minute.</p> : null;
  const restartButton = onRestart ? (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="w-full"
      disabled={busy}
      onClick={onRestart}
    >
      <RotateCcw size={16} />
      Restart
    </Button>
  ) : null;

  const badge = resync?.busy ? <Pill className="!h-auto min-h-6 max-w-full" tone={resyncPhaseTone(resync.phase)} indicator>{resyncPhaseLabel[resync.phase]}</Pill> : refreshing ? (
    <Pill tone="warn" indicator>
      Restarting
    </Pill>
  ) : null;

  const nodeProcess = refreshing ? undefined : status?.nodeProcess;
  if (nodeProcess) {
    return (
      <div className="h-full min-w-0">
        <MinimaStatGrid title="Node process" badge={badge} footer={restartingHint ? <div className="gap-detail-close grid">{restartingHint}{restartButton}</div> : restartButton}>
          <MinimaStatCell label="State" value={nodeProcess.running ? "Running" : "Stopped"} />
          <MinimaStatCell label="Started" value={new Date(nodeProcess.startedAt).toLocaleString()} />
          <MinimaStatCell label="Restarts" value={String(nodeProcess.restartCount)} />
        </MinimaStatGrid>
      </div>
    );
  }

  return (
    <div className="h-full min-w-0">
      <MinimaStatGrid
        title="Container health"
        badge={badge}
        footer={restartingHint ? <div className="gap-detail-close grid">{restartingHint}{restartButton}</div> : restartButton}
      >
        <MinimaStatCell label="CPU load" value={cpuLabel} />
        <MinimaStatCell label="Container memory" value={memoryLabel} />
        <MinimaStatCell label="State" value={stateLabel} />
        <MinimaStatCell label="Runtime" value={runtimeLabel} />
      </MinimaStatGrid>
    </div>
  );
}
