import { RotateCcw } from "lucide-react";
import type { MinimaNodeStatus } from "../../app/types";
import { Button } from "../../components/ui/Button";
import { LoadingDots } from "../../components/ui/LoadingDots";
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
}: {
  status: MinimaNodeStatus | null;
  loading: boolean;
  busy?: boolean;
  refreshing?: boolean;
  onRestart?: () => void;
}) {
  const container = refreshing ? undefined : status?.container;
  const unavailable = (loading || refreshing) && !container ? <LoadingDots /> : "—";

  const telemetryUnavailable = container?.metricsPending ? <LoadingDots /> : unavailable;
  const cpuLabel = container?.cpuPercent != null ? `${container.cpuPercent}%` : telemetryUnavailable;
  // Raspberry Pi OS turns off per-container memory tracking, so Docker reports CPU but no memory there.
  const memoryUntracked = container?.cpuPercent != null && !container.memory;
  const memoryLabel = formatContainerMemory(container) ?? (memoryUntracked ? "Not available" : telemetryUnavailable);
  const stateLabel = formatContainerState(container?.state) ?? unavailable;
  const runtimeLabel = container?.status ?? unavailable;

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

  const nodeProcess = refreshing ? undefined : status?.nodeProcess;
  if (nodeProcess) {
    return (
      <div className="h-full min-w-0">
        <MinimaStatGrid title="Node process" footer={restartButton}>
          <MinimaStatCell label="State" value={nodeProcess.running ? "Running" : "Stopped"} />
          <MinimaStatCell label="Started" value={new Date(nodeProcess.startedAt).toLocaleString()} />
          <MinimaStatCell label="Restarts" value={String(nodeProcess.restartCount)} />
        </MinimaStatGrid>
      </div>
    );
  }

  return (
    <div className="h-full min-w-0">
      <MinimaStatGrid title="Container health" footer={restartButton}>
        <MinimaStatCell label="CPU load" value={cpuLabel} />
        <MinimaStatCell label="Container memory" value={memoryLabel} />
        <MinimaStatCell label="State" value={stateLabel} />
        <MinimaStatCell label="Runtime" value={runtimeLabel} />
      </MinimaStatGrid>
    </div>
  );
}
