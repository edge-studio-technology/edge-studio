import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Star } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { LoadingDots } from "../../components/ui/LoadingDots";
import { getLoyaltySummary } from "./loyaltyApi";
import { dashboardStatusLine, formatLp } from "./loyaltyFormat";
import type { LoadFailureKind } from "./loyaltyTypes";
import { useLoyaltyResource } from "./useLoyaltyResource";

const REWARDS_PATH = "/node?view=rewards";
const TONE_CLASS = { neutral: "text-text-tertiary", warning: "text-text-warning", error: "text-text-error", link: "text-text-tertiary" } as const;
const FAILURE_TEXT: Record<LoadFailureKind, { title: string; line: ReactNode }> = {
  not_enabled: { title: "Not on yet", line: "Loyalty Points aren't switched on yet" },
  connect_required: {
    title: "Not connected",
    line: (
      <Link to="/integritas" className="underline">
        Connect Integritas to start earning
      </Link>
    ),
  },
  unavailable: { title: "Unavailable", line: "We'll try again automatically" },
};

/** The LP half of the dashboard card (TC-FR164-01): available LP, one status line, and a way to Rewards. */
function LoyaltyBalanceSide() {
  const summary = useLoyaltyResource(getLoyaltySummary, "dashboard-summary", { intervalMs: 60_000 });
  let value: ReactNode = <LoadingDots />;
  let line: ReactNode = null;
  if (summary.state === "failed") {
    value = FAILURE_TEXT[summary.failure].title;
    line = <span className="text-text-tertiary">{FAILURE_TEXT[summary.failure].line}</span>;
  } else if (summary.state === "ready" && !summary.data.hasAccount) {
    value = "No LP yet";
    line = (
      <Link to={REWARDS_PATH} className="text-text-tertiary underline">
        See how to earn
      </Link>
    );
  } else if (summary.state === "ready") {
    const status = dashboardStatusLine(summary.data);
    value = <span className="tabular-nums">{formatLp(summary.data.balance.available)}</span>;
    line =
      status.tone === "link" ? (
        <Link to={REWARDS_PATH} className="text-text-tertiary underline">
          {status.text}
        </Link>
      ) : (
        <span className={TONE_CLASS[status.tone]}>{status.text}</span>
      );
  }

  return (
    <div className="gap-detail-next flex w-full min-w-0 flex-col items-start @2xl/wallet-lp:items-end @2xl/wallet-lp:text-right">
      <p className="type-meta text-text-primary m-0 flex items-center gap-1">
        <Star className="size-4" aria-hidden /> Loyalty Points (LP)
      </p>
      <div className="type-title text-text-primary min-w-0 truncate tracking-[-0.02em]">{value}</div>
      <p className="type-meta m-0">{line}</p>
      <Link to={REWARDS_PATH} className="type-meta text-text-primary underline">
        View rewards
      </Link>
    </div>
  );
}

/** One dashboard card: the Minima wallet on the left, LP on the right, a diagonal line between them; stacked when narrow. */
export function WalletLoyaltyCard({ wallet }: { wallet: ReactNode }) {
  return (
    <div className="@container/wallet-lp col-span-full">
      <Card size="Compact" className="grid w-full grid-cols-1 @2xl/wallet-lp:grid-cols-[1fr_56px_1fr]">
        <div className="min-w-0">{wallet}</div>
        <svg
          aria-hidden="true"
          className="text-stroke-secondary h-8 w-full @2xl/wallet-lp:h-full"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <line x1="100" y1="0" x2="0" y2="100" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <LoyaltyBalanceSide />
      </Card>
    </div>
  );
}
