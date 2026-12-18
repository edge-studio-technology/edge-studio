import { useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import type { Tone } from "../../app/types";
import { useToast } from "../../components/ToastProvider";
import { ErrorContentState } from "../../components/patterns/ErrorContentState";
import { LoadingState } from "../../components/patterns/LoadingState";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { CheckboxField } from "../../components/ui/CheckboxField";
import { Modal } from "../../components/ui/Modal";
import { Pill } from "../../components/ui/Pill";
import type { ApiError } from "../../lib/api";
import { describeLoadFailure } from "../../lib/errors";
import { useAuth } from "../auth/hooks";
import { bindLoyaltyWallet, getLoyaltyWallet } from "./loyaltyApi";
import { formatUtc } from "./loyaltyFormat";
import type { LoyaltyWalletBindResult, LoyaltyWalletStatus } from "./loyaltyTypes";
import { LoyaltyLoadMessage } from "./LoyaltyLoadMessage";
import { useLoyaltyResource } from "./useLoyaltyResource";

type Shown = LoyaltyWalletStatus["state"] | "expired";

const PILL: Record<Shown, { label: string; tone: Tone }> = {
  none: { label: "Not linked", tone: "neutral" },
  linked: { label: "Linked", tone: "good" },
  pending: { label: "Confirm the change", tone: "warn" },
  expired: { label: "Request expired", tone: "neutral" },
  hold: { label: "Redeeming paused", tone: "warn" },
};

const BIND_TOAST: Record<LoyaltyWalletBindResult["status"], { title: string; message: string }> = {
  bound: { title: "Wallet linked", message: "MINIMA you redeem goes to this wallet." },
  unchanged: { title: "Wallet already linked", message: "This node gave the wallet that is already linked." },
  pending_confirmation: {
    title: "Confirm the change on the Integritas website",
    message: "Sign in there within 24 hours. Until then your current wallet stays in use.",
  },
};

function WalletRow({ label, address }: { label: string; address: string | null }) {
  return (
    <div className="type-meta grid gap-detail-close rounded-md border border-stroke-secondary p-pad-tight @2xl:grid-cols-[10rem_1fr]">
      <span className="text-text-tertiary">{label}</span>
      <span className="text-text-primary font-mono break-all">{address ?? "None"}</span>
    </div>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="type-body gap-detail-close m-0 flex items-start rounded-md border border-text-warning p-pad-tight">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

function HoldNotice({ until }: { until: string }) {
  return <Warning>You can redeem again from {formatUtc(until)}. We wait 24 hours after a wallet change, in case someone else changed it.</Warning>;
}

const BACKUP_WARNING = "If this wallet is on an Edge Studio device and the device breaks, its MINIMA is lost unless you have a backup.";

function LinkDialog({ onClose, onLinked }: { onClose: () => void; onLinked: (result: LoyaltyWalletBindResult) => void }) {
  const { showToast } = useToast();
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const link = async () => {
    setBusy(true);
    try {
      onLinked(await bindLoyaltyWallet());
    } catch (error) {
      showToast({ tone: "error", title: "Wallet not linked", message: (error as ApiError).message || "The wallet could not be linked. Try again later." });
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Use this node's wallet for your MINIMA?"
      description="Your node signs once to prove that this wallet is yours. Nothing is sent or spent."
      onClose={onClose}
      closeDisabled={busy}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!acknowledged || busy} onClick={() => void link()}>
            Link wallet
          </Button>
        </>
      }
    >
      <div className="gap-detail-next grid">
        <Warning>This wallet exists only on this device. If the device breaks, or you remove Edge Studio with its data, its MINIMA is lost unless you have a backup.</Warning>
        <CheckboxField
          label="I have a backup, or I will make one before I redeem."
          checked={acknowledged}
          disabled={busy}
          onChange={(event) => setAcknowledged(event.currentTarget.checked)}
        />
      </div>
    </Modal>
  );
}

/** Rewards view, payout wallet (08j, FR-3, FR-7): link this node's wallet, see a change waiting for website confirmation, and the 24-hour hold. */
export function LoyaltyWalletSection() {
  const isAdmin = useAuth().user?.role === "admin"; // binding is an admin-only route
  const { showToast } = useToast();
  const wallet = useLoyaltyResource(getLoyaltyWallet, "wallet", { intervalMs: 60_000 });
  const [linking, setLinking] = useState(false);

  const linked = (result: LoyaltyWalletBindResult) => {
    setLinking(false);
    showToast({ tone: "success", ...BIND_TOAST[result.status] });
    wallet.reload();
  };

  let shown: Shown | null = null;
  let body: ReactNode = null;
  let action: string | null = null;
  if (wallet.state === "loading") body = <LoadingState />;
  if (wallet.state === "failed") {
    body =
      wallet.failure === "unavailable" ? (
        <ErrorContentState title="Payout wallet unavailable" description={describeLoadFailure(wallet.error)} onRetry={wallet.reload} />
      ) : (
        <LoyaltyLoadMessage failure={wallet.failure} />
      );
  }
  if (wallet.state === "ready") {
    const status = wallet.data;
    const expired = status.state === "pending" && (!status.pendingExpiresAt || new Date(status.pendingExpiresAt).getTime() <= Date.now());
    shown = expired ? "expired" : status.state;
    if (shown === "none") {
      body = <p className="type-meta text-text-tertiary m-0">MINIMA you redeem goes to a wallet of this node. Link it once. There is no waiting time the first time.</p>;
      action = "Use this node's wallet";
    } else if (shown === "pending") {
      body = (
        <>
          <WalletRow label="New wallet" address={status.pendingAddress} />
          <WalletRow label="Wallet now" address={status.address} />
          <Warning>
            Sign in to the Integritas website and confirm this wallet by {formatUtc(status.pendingExpiresAt!)}. Until then your current wallet stays in use.{" "}
            <a href={status.confirmUrl} target="_blank" rel="noreferrer" className="underline">
              Confirm or cancel on the Integritas website
            </a>
          </Warning>
          {status.holdUntil ? <HoldNotice until={status.holdUntil} /> : null}
        </>
      );
    } else if (shown === "expired") {
      body = (
        <>
          <WalletRow label="Wallet now" address={status.address} />
          <p className="type-meta text-text-tertiary m-0">
            The change to {status.pendingAddress} was not confirmed in time, so your current wallet stays in use. Use this node&apos;s wallet again to retry.
          </p>
        </>
      );
      action = "Use this node's wallet";
    } else {
      body = (
        <>
          <WalletRow label="Wallet" address={status.address} />
          {shown === "hold" && status.holdUntil ? <HoldNotice until={status.holdUntil} /> : null}
          <Warning>{BACKUP_WARNING}</Warning>
        </>
      );
      action = "Use another address of this node";
    }
  }

  return (
    <Card className="gap-detail-next grid w-full">
      <div className="flex items-start justify-between gap-detail-next">
        <h2 className="type-title text-text-primary m-0">Payout wallet</h2>
        {shown ? <Pill tone={PILL[shown].tone}>{PILL[shown].label}</Pill> : null}
      </div>
      {body}
      {action && isAdmin ? (
        <div>
          <Button type="button" variant={shown === "none" || shown === "expired" ? "primary" : "secondary"} onClick={() => setLinking(true)}>
            {action}
          </Button>
        </div>
      ) : null}
      {action && !isAdmin ? <p className="type-meta text-text-tertiary m-0">Only an admin can link a wallet.</p> : null}
      {linking ? <LinkDialog onClose={() => setLinking(false)} onLinked={linked} /> : null}
    </Card>
  );
}
