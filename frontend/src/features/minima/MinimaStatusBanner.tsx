import { useState } from "react";
import type { MinimaNodeStatus, MinimaResyncSummary } from "../../app/types";
import { ErrorAlert } from "../../components/patterns/ErrorAlert";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { SpinnerAlt } from "../../components/ui/SpinnerAlt";
import { useResyncElapsed } from "./useResyncElapsed";

const DISMISSED_RESYNC_KEY = "minima-dismissed-resync";

type NodeActivity = { title: string; message: string };

function describeNodeActivity(status: MinimaNodeStatus | null, restarting: boolean): NodeActivity | null {
  if (restarting || status?.state === "restarting") {
    return { title: "Minima node is restarting", message: "It will be back shortly." };
  }
  if (status?.state === "starting") {
    return {
      title: "Minima node is starting",
      message: "This can take a few minutes, and high CPU use is normal. Details appear when the node is ready.",
    };
  }
  if (status?.state === "running" && status.sync.status === "syncing") {
    return {
      title: "Minima node is syncing with the network",
      message: "CPU use stays high until it has caught up.",
    };
  }
  return null;
}

/** The one place on the Minima page that says what the node is busy with; the cards below show only values. */
export function MinimaStatusBanner({
  status,
  resync,
  restarting,
  onViewProgress,
}: {
  status: MinimaNodeStatus | null;
  resync: MinimaResyncSummary | null;
  restarting: boolean;
  onViewProgress: () => void;
}) {
  const elapsed = useResyncElapsed(resync);
  const [dismissedId, setDismissedId] = useState(() => localStorage.getItem(DISMISSED_RESYNC_KEY));
  const viewProgress = (
    <Button type="button" size="sm" variant="secondary" onClick={onViewProgress}>
      View progress
    </Button>
  );

  const unresolved = resync && !resync.recovered && (resync.outcome === "failed" || resync.outcome === "unconfirmed");
  if (unresolved && (resync.busy || dismissedId !== resync.id)) {
    return (
      <ErrorAlert
        status="warning"
        className="w-full !max-w-none"
        title={resync.outcome === "failed" ? "The last resync failed" : "The last resync could not be confirmed"}
        action={
          <div className="gap-detail-next flex flex-wrap">
            {viewProgress}
            {resync.busy ? null : (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  localStorage.setItem(DISMISSED_RESYNC_KEY, resync.id);
                  setDismissedId(resync.id);
                }}
              >
                Dismiss
              </Button>
            )}
          </div>
        }
      >
        {resync.busy
          ? "Restart and Resync are paused while Edge Studio checks the node."
          : "See the progress details for what happened."}
      </ErrorAlert>
    );
  }

  const activity = resync?.busy
    ? { title: "Minima node is resyncing", message: "Restart and Resync are paused until it finishes." }
    : describeNodeActivity(status, restarting);
  if (!activity) return null;

  return (
    <Card size="Compact" className="gap-detail-close border-stroke-warning flex w-full flex-wrap items-center border">
      <SpinnerAlt size="sm" />
      <div className="gap-detail-tight grid min-w-0 flex-1" role="status">
        <strong className="type-body-em text-text-primary">{activity.title}</strong>
        <p className="type-body text-text-secondary m-0">{activity.message}</p>
      </div>
      {resync?.busy ? (
        <>
          <span className="type-meta text-text-tertiary">{elapsed}</span>
          {viewProgress}
        </>
      ) : null}
    </Card>
  );
}
