import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { useToast } from "../../components/ToastProvider";
import { ErrorAlert } from "../../components/patterns/ErrorAlert";
import { ErrorContentState } from "../../components/patterns/ErrorContentState";
import { LoadingState } from "../../components/patterns/LoadingState";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Modal } from "../../components/ui/Modal";
import { Pill } from "../../components/ui/Pill";
import { TruncatedHash } from "../../components/ui/TruncatedHash";
import type { ApiError } from "../../lib/api";
import { describeLoadFailure } from "../../lib/errors";
import { shortHash } from "../../lib/format";
import { useAuth } from "../auth/hooks";
import { askStockEmail, cancelRedemption, getRedemptionOptions, getRedemptions } from "./loyaltyApi";
import { formatLp, formatUtc } from "./loyaltyFormat";
import type { Redemption, RedemptionOptions, RedemptionPage } from "./loyaltyTypes";
import { LoyaltyLoadMessage } from "./LoyaltyLoadMessage";
import { LoyaltyRedeemDialog } from "./LoyaltyRedeemDialog";
import { blockerMessage, combinedPaymentText, everyAffordablePackGone, formatMinima, packLine, redemptionStatus, refusalText, stockGoneText } from "./redemptionFormat";
import { useLoyaltyResource, type LoyaltyResource } from "./useLoyaltyResource";

const NOT_AVAILABLE = "redemption_not_available";

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="gap-detail-close grid rounded-md border border-stroke-secondary p-pad-tight">
      <p className="type-body text-text-primary m-0 font-medium">{title}</p>
      <p className="type-meta text-text-tertiary m-0">{children}</p>
    </div>
  );
}

function Blockers({ options }: { options: RedemptionOptions }) {
  if (!options.blockers.length) return null;
  return (
    <ul aria-label="What blocks redeeming" className="m-0 grid list-none gap-detail-close p-0">
      {options.blockers.map((blocker) => {
        const message = blockerMessage(blocker);
        return (
          <li key={blocker.code} className="type-meta gap-detail-close flex items-start rounded-md border border-text-warning p-pad-tight">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              <span className="text-text-primary block font-medium">{message.title}</span>
              <span className="text-text-secondary">{message.text}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Packs({ options, available }: { options: RedemptionOptions; available: number }) {
  const blocked = options.blockers.length > 0;
  return (
    <ul aria-label="Packs" className="m-0 grid list-none grid-cols-2 gap-detail-close p-0 @2xl:grid-cols-4">
      {options.packs.map((pack) => (
        <li key={pack.lp} className="grid gap-detail-fine rounded-md border border-stroke-secondary p-pad-tight">
          <span className="type-body text-text-primary font-medium tabular-nums">{formatLp(pack.lp)}</span>
          {options.open && pack.usd !== undefined ? <span className="type-meta text-text-secondary">${pack.usd} of MINIMA</span> : null}
          <span className={`type-meta ${pack.state === "available" && options.open && !blocked ? "text-text-success" : "text-text-tertiary"}`}>
            {packLine(pack, { open: options.open, blocked, stockReturnsAt: options.stockReturnsAt, available })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function StockGone({ options, isAdmin, onAsk }: { options: RedemptionOptions; isAdmin: boolean; onAsk: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  if (!everyAffordablePackGone(options)) return null;
  return (
    <div className="gap-detail-close grid rounded-md border border-stroke-secondary p-pad-tight">
      <p className="type-body text-text-primary m-0">{stockGoneText(options.stockReturnsAt)}</p>
      {options.stockEmail ? (
        <p className="type-meta text-text-secondary m-0">We email you when they are back.</p>
      ) : isAdmin ? (
        <div>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onAsk().finally(() => setBusy(false));
            }}
          >
            Email me when they are back
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RedemptionRow({ redemption, isAdmin, onCancel }: { redemption: Redemption; isAdmin: boolean; onCancel: (redemption: Redemption) => void }) {
  const status = redemptionStatus(redemption);
  return (
    <li className="type-meta grid gap-detail-close border-t border-stroke-secondary py-2">
      <div className="flex flex-wrap items-center justify-between gap-detail-close">
        <span className="text-text-primary font-medium tabular-nums">
          {formatLp(redemption.lp)} for {formatMinima(redemption.minima)}
        </span>
        <Pill tone={status.tone}>{status.label}</Pill>
      </div>
      <span className="text-text-secondary">{status.text}</span>
      <span className="text-text-secondary">Requested {formatUtc(redemption.createdAt)}</span>
      {redemption.status === "queued" && redemption.nextPayoutRunAt ? (
        <span className="text-text-secondary">Expected payout run: {formatUtc(redemption.nextPayoutRunAt)} (estimate)</span>
      ) : null}
      {redemption.status === "paid" ? (
        <div className="grid gap-detail-fine">
          {redemption.paidAt ? <span className="text-text-secondary">Paid {formatUtc(redemption.paidAt)}</span> : null}
          {combinedPaymentText(redemption) ? <span className="text-text-secondary">{combinedPaymentText(redemption)}</span> : null}
          {redemption.txId ? (
            <span className="text-text-secondary flex flex-wrap items-center gap-2">
              Transaction <TruncatedHash value={redemption.txId} />
            </span>
          ) : null}
          {redemption.txId && redemption.inWallet ? (
            <Link to={`/wallet?${new URLSearchParams({ q: redemption.txId, direction: "in" })}`} className="underline">
              See the incoming payment in Wallet
            </Link>
          ) : (
            <span className="text-text-secondary">The incoming payment is not in this device&apos;s Wallet yet.</span>
          )}
        </div>
      ) : null}
      {redemption.status === "held" && isAdmin ? (
        <div>
          <Button type="button" variant="secondary" size="sm" onClick={() => onCancel(redemption)}>
            Cancel and get LP back
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function RedemptionList({ list, isAdmin, onCancel }: { list: LoyaltyResource<RedemptionPage>; isAdmin: boolean; onCancel: (redemption: Redemption) => void }) {
  const [older, setOlder] = useState<{ items: Redemption[]; cursor: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  if (list.state === "loading") return null;
  if (list.state === "failed") {
    if ((list.error as ApiError)?.errorCode === NOT_AVAILABLE || list.failure !== "unavailable") return null;
    return (
      <ErrorAlert title="Your redemptions could not be loaded">
        <div className="grid gap-detail-close">
          <span>{describeLoadFailure(list.error)}</span>
          <div>
            <Button type="button" variant="secondary" size="sm" onClick={list.reload}>
              Try again
            </Button>
          </div>
        </div>
      </ErrorAlert>
    );
  }
  const items = [...list.data.items, ...(older?.items ?? [])];
  if (!items.length) return null;
  const cursor = older ? older.cursor : list.data.nextCursor;
  const loadOlder = async () => {
    if (!cursor) return;
    setBusy(true);
    try {
      const page = await getRedemptions(cursor);
      setOlder({ items: [...(older?.items ?? []), ...page.items], cursor: page.nextCursor });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-detail-close">
      <h3 className="type-body text-text-primary m-0 font-medium">Your redemptions</h3>
      <ul className="m-0 grid list-none gap-0 p-0">
        {items.map((redemption) => (
          <RedemptionRow key={redemption.id} redemption={redemption} isAdmin={isAdmin} onCancel={onCancel} />
        ))}
      </ul>
      {cursor ? (
        <div>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void loadOlder()}>
            Show older
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CancelDialog({ redemption, onClose, onDone }: { redemption: Redemption; onClose: () => void; onDone: () => void }) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true);
    try {
      const result = await cancelRedemption(redemption.id);
      // Say the LP is back only once Integritas answers cancelled.
      if (result.status === "cancelled") {
        showToast({ tone: "success", title: "Redemption cancelled", message: `Your ${formatLp(redemption.lp)} is back in your available balance.` });
      }
    } catch (error) {
      const { errorCode, message } = (error ?? {}) as ApiError;
      showToast({ tone: "error", title: "Not cancelled", message: errorCode?.startsWith("redemption_") ? refusalText(errorCode) : message || "Try again later." });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <Modal
      title="Cancel this redemption?"
      description={`Your ${formatLp(redemption.lp)} goes back to your available balance. No MINIMA is sent.`}
      onClose={onClose}
      closeDisabled={busy}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Keep it
          </Button>
          <Button type="button" variant="danger" disabled={busy} onClick={() => void cancel()}>
            Cancel redemption
          </Button>
        </>
      }
    />
  );
}

/** Rewards view, Spend LP (LP-08, FR-145, FR-170 to FR-172, FR-184, FR-185): packs, every blocker, the redeem steps and the redemptions. */
export function LoyaltyRedeemSection({ available, onBalanceChanged }: { available: number; onBalanceChanged: () => void }) {
  const isAdmin = useAuth().user?.role === "admin"; // spending LP is an admin-only route
  const { showToast } = useToast();
  const options = useLoyaltyResource(getRedemptionOptions, "redemption-options", { intervalMs: 60_000, refreshOnFocus: true });
  const list = useLoyaltyResource(() => getRedemptions(), "redemptions", { intervalMs: 60_000, refreshOnFocus: true });
  const [redeeming, setRedeeming] = useState(false);
  const [cancelling, setCancelling] = useState<Redemption | null>(null);

  const changed = () => {
    options.refresh();
    list.refresh();
    onBalanceChanged();
  };
  const askEmail = async () => {
    try {
      await askStockEmail();
      options.refresh();
    } catch (error) {
      showToast({ tone: "error", title: "Not asked", message: (error as ApiError).message || "Try again later." });
    }
  };

  let body: ReactNode = null;
  if (options.state === "loading") body = <LoadingState />;
  if (options.state === "failed") {
    const notAvailable = (options.error as ApiError)?.errorCode === NOT_AVAILABLE || options.failure === "not_enabled";
    body = notAvailable ? (
      <Message title="Not available yet">Redeeming LP for MINIMA isn&apos;t available yet. You keep earning.</Message>
    ) : options.failure === "connect_required" ? (
      <LoyaltyLoadMessage failure="connect_required" />
    ) : (
      <ErrorContentState title="Redeeming unavailable" description={describeLoadFailure(options.error)} onRetry={options.reload} />
    );
  }
  if (options.state === "ready") {
    const data = options.data;
    if (!data.open) {
      body = data.blockers.some((blocker) => blocker.code === "programme_off") ? (
        <LoyaltyLoadMessage failure="not_enabled" />
      ) : (
        <>
          <Message title="Not open yet">Redeeming isn&apos;t open yet. You keep earning. Your LP still has its usual expiry date.</Message>
          <Packs options={data} available={available} />
        </>
      );
    } else {
      const canStart = data.blockers.every((blocker) => blocker.code === "declaration_needed") && data.packs.some((pack) => pack.state === "available");
      body = (
        <>
          <Blockers options={data} />
          <Packs options={data} available={available} />
          <StockGone options={data} isAdmin={isAdmin} onAsk={askEmail} />
          <div className="type-meta text-text-secondary grid gap-detail-fine">
            {data.walletAddress ? (
              <span>
                Paid to {data.walletOnThisDevice ? "this device's wallet" : "your linked wallet"} <span className="font-mono">{shortHash(data.walletAddress)}</span>
              </span>
            ) : null}
            {data.nextPayoutRunAt ? <span>Next payout run: {formatUtc(data.nextPayoutRunAt)} (estimate)</span> : null}
            <span>One redemption every 7 days.</span>
          </div>
          {isAdmin ? (
            <div>
              <Button type="button" disabled={!canStart} onClick={() => setRedeeming(true)}>
                Spend LP
              </Button>
            </div>
          ) : (
            <p className="type-meta text-text-tertiary m-0">Only an admin can spend LP.</p>
          )}
          {redeeming ? (
            <LoyaltyRedeemDialog
              options={data}
              available={available}
              onClose={() => setRedeeming(false)}
              onChanged={changed}
              onCancelHeld={(redemption) => {
                setRedeeming(false);
                setCancelling(redemption);
              }}
            />
          ) : null}
        </>
      );
    }
  }

  return (
    <Card className="gap-detail-next grid w-full">
      <div className="grid gap-detail-close">
        <h2 className="type-title text-text-primary m-0">Spend LP</h2>
        <p className="type-meta text-text-tertiary m-0">Turn LP into a pack of MINIMA, paid to your payout wallet.</p>
      </div>
      {body}
      {/* When the options failed, their error state already says so; the list then shows only what it has. */}
      {options.state !== "failed" || list.state === "ready" ? <RedemptionList list={list} isAdmin={isAdmin} onCancel={setCancelling} /> : null}
      {cancelling ? (
        <CancelDialog
          redemption={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => {
            setCancelling(null);
            changed();
          }}
        />
      ) : null}
    </Card>
  );
}
