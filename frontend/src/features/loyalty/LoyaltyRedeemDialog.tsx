import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Check } from "lucide-react";
import { ErrorAlert } from "../../components/patterns/ErrorAlert";
import { Button } from "../../components/ui/Button";
import { CheckboxField } from "../../components/ui/CheckboxField";
import { Modal } from "../../components/ui/Modal";
import { RadioField } from "../../components/ui/RadioField";
import { SelectField } from "../../components/ui/SelectField";
import type { ApiError } from "../../lib/api";
import { shortHash } from "../../lib/format";
import { captureRedemption, declareRedemption, quoteRedemption } from "./loyaltyApi";
import { formatLp, formatUtc } from "./loyaltyFormat";
import type { Redemption, RedemptionBlocker, RedemptionOptions, RedemptionQuote } from "./loyaltyTypes";
import { blockerMessage, DECLARATION_WORDING_VER, declarationChoices, formatMinima, packLine, refusalText } from "./redemptionFormat";

type Step = "declaration" | "pack" | "quote" | "confirm" | "done" | "refused";
type HeldQuote = { quote: RedemptionQuote; receivedAt: number; key: string; lost: boolean };

const QUOTE_EXPIRED = "This quote has expired. A quote is held for 15 minutes. No LP was taken.";
const NO_ANSWER = "We could not confirm this. We do not know if it was received. Trying again is safe: it cannot take your LP twice.";

/** One key per quote: a retry after a lost answer sends the same key, so Integritas never takes the LP twice (FR-55). */
const attemptKey = (quoteId: string) => `es-${quoteId}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** A refusal Integritas named, as opposed to no answer at all (network, timeout, 5xx, rate limit). */
function namedRefusal(error: unknown): string | null {
  const { status, errorCode } = (error ?? {}) as ApiError;
  if (!errorCode?.startsWith("redemption_") || errorCode === "redemption_rate_limited") return null;
  return status === 400 || status === 404 || status === 409 ? errorCode : null;
}

/** The blockers Integritas named with a quote or capture refusal, if any. */
function refusalBlockers(error: unknown): RedemptionBlocker[] {
  const blockers = ((error as ApiError)?.details?.raw as { blockers?: unknown } | undefined)?.blockers;
  return Array.isArray(blockers) ? blockers.filter((blocker): blocker is RedemptionBlocker => typeof (blocker as RedemptionBlocker)?.code === "string") : [];
}

function RefusalBlockers({ blockers }: { blockers: RedemptionBlocker[] }) {
  if (!blockers.length) return null;
  return (
    <ul aria-label="Why it was refused" className="m-0 grid list-none gap-detail-close p-0">
      {blockers.map((blocker) => {
        const message = blockerMessage(blocker);
        return (
          <li key={blocker.code}>
            <ErrorAlert status="warning" title={message.title}>
              {message.text}
            </ErrorAlert>
          </li>
        );
      })}
    </ul>
  );
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="type-body gap-detail-close m-0 flex items-start rounded-md border border-text-warning p-pad-tight">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="grid gap-detail-close">{children}</div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="type-meta grid gap-detail-close border-t border-stroke-secondary py-2 @2xl:grid-cols-[10rem_1fr]">
      <span className="text-text-tertiary">{label}</span>
      <span className="text-text-primary break-all">{children}</span>
    </div>
  );
}

/** Works the countdown out from `expiresAt`, so a sleeping tab cannot stretch it. Screen readers hear 5 min, 1 min and 0 only. */
function Countdown({ held, now }: { held: HeldQuote; now: number }) {
  const ends = Date.parse(held.quote.expiresAt);
  const left = Math.max(0, ends - now);
  const total = Math.max(1, ends - held.receivedAt);
  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);
  const spoken = left === 0 ? "This quote has expired." : left <= 60_000 ? "1 minute left on this quote." : left <= 300_000 ? "5 minutes left on this quote." : "";
  return (
    <div className="grid gap-detail-close">
      <p className="type-meta text-text-secondary m-0" aria-hidden>
        Held for {minutes}:{String(seconds).padStart(2, "0")}
      </p>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-secondary" aria-hidden>
        <div className="h-full bg-surface-accent" style={{ width: `${(left / total) * 100}%` }} />
      </div>
      <p className="sr-only" aria-live="polite">
        {spoken}
      </p>
    </div>
  );
}

function WalletWarning({ options }: { options: RedemptionOptions }) {
  if (options.walletOnThisDevice) {
    return (
      <Warning>
        <span>
          This wallet exists only on this device. The MINIMA goes to the wallet stored on this device and nowhere else. If you delete that wallet, or the
          device fails and you have no backup, the MINIMA is lost. Nobody can get it back for you.
        </span>
        <Link to="/node" className="underline">
          Back up on the Node tab
        </Link>
      </Warning>
    );
  }
  return (
    <Warning>
      <span>
        The MINIMA goes to your linked wallet and nowhere else. That wallet exists only on the Edge Studio device that linked it. If it is deleted, or that
        device fails and you have no backup, the MINIMA is lost. Nobody can get it back for you.
      </span>
    </Warning>
  );
}

function RequestedSteps() {
  const steps = [
    { label: "Requested", done: true },
    { label: "Payout run", done: false },
    { label: "Paid", done: false },
  ];
  return (
    <ol className="type-meta m-0 grid list-none gap-detail-close p-0 @2xl:grid-cols-3">
      {steps.map((step) => (
        <li key={step.label} className="flex items-center gap-2 rounded-md border border-stroke-secondary p-pad-tight">
          {step.done ? <Check className="size-4 text-text-success" aria-hidden /> : <span className="size-4 rounded-full border border-stroke-primary" aria-hidden />}
          <span className="text-text-primary">{step.label}</span>
          <span className="sr-only">{step.done ? "done" : "not yet"}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The redeem steps (#1547 "Building the screens"): declaration once, pack, quote, confirm with the wallet warning (FR-145),
 * and the answer. Admin only; Integritas checks every rule again at each step.
 */
export function LoyaltyRedeemDialog({
  options,
  available,
  onClose,
  onChanged,
  onCancelHeld,
}: {
  options: RedemptionOptions;
  available: number;
  onClose: () => void;
  onChanged: () => void;
  onCancelHeld: (redemption: Redemption) => void;
}) {
  const [step, setStep] = useState<Step>(options.declarationNeeded ? "declaration" : "pack");
  const [packLp, setPackLp] = useState<number | null>(() => options.packs.find((pack) => pack.state === "available")?.lp ?? null);
  const [held, setHeld] = useState<HeldQuote | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [problemBlockers, setProblemBlockers] = useState<RedemptionBlocker[]>([]);
  const [answer, setAnswer] = useState<Redemption | null>(null);
  const [country, setCountry] = useState("");
  const [adult, setAdult] = useState(false);
  const now = useNow(step === "quote" || step === "confirm");

  const otherBlockers = options.blockers.filter((blocker) => blocker.code !== "declaration_needed");
  const expired = held !== null && !held.lost && now >= Date.parse(held.quote.expiresAt) && (step === "quote" || step === "confirm");

  const declare = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await declareRedemption(country, options.declarationWordingVer ?? DECLARATION_WORDING_VER);
      onChanged();
      setStep("pack");
    } catch (error) {
      const { errorCode, message } = (error ?? {}) as ApiError;
      if (errorCode === "redemption_already_declared") {
        onChanged();
        setStep("pack");
      } else if (errorCode === "redemption_stale_wording" && options.declarationWordingVer !== undefined) {
        // The options name the current wording: re-read them and ask again.
        onChanged();
        setAdult(false);
        setProblem("The declaration has changed. Read it again and confirm.");
      } else if (errorCode === "redemption_stale_wording") {
        setProblem("The declaration has changed. Update Edge Studio, then try again.");
      } else {
        setProblem(message || "The declaration could not be saved. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const getQuote = async () => {
    if (packLp === null) return;
    setBusy(true);
    setProblem(null);
    setProblemBlockers([]);
    setAcknowledged(false);
    try {
      const quote = await quoteRedemption(packLp);
      setHeld({ quote, receivedAt: Date.now(), key: attemptKey(quote.quoteId), lost: false });
      setStep("quote");
    } catch (error) {
      setProblem(namedRefusal(error) ? refusalText((error as ApiError).errorCode) : (error as ApiError).message || "No quote could be made. Try again.");
      setProblemBlockers(refusalBlockers(error));
      setStep("pack");
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const redeem = async () => {
    if (!held) return;
    setBusy(true);
    setProblem(null);
    try {
      const redemption = await captureRedemption(held.quote.quoteId, held.key);
      setAnswer(redemption);
      setStep("done");
      onChanged();
    } catch (error) {
      const code = namedRefusal(error);
      if (code === "redemption_quote_expired") {
        setHeld({ ...held, lost: false, quote: { ...held.quote, expiresAt: new Date(0).toISOString() } });
      } else if (code) {
        setProblem(refusalText(code));
        setProblemBlockers(refusalBlockers(error));
        setStep("refused");
        onChanged();
      } else {
        // No answer: keep the same quote and key, so trying again is safe.
        setHeld({ ...held, lost: true });
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  let title = "Choose a pack";
  let description: ReactNode = undefined;
  let body: ReactNode = null;
  let footer: ReactNode = null;
  const closeButton = (label = "Close") => (
    <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
      {label}
    </Button>
  );

  if (step === "declaration") {
    title = "Before your first redemption";
    description = "Confirm your age and tell us where you live. Redeeming is not offered in some countries.";
    body = (
      <div className="gap-detail-next grid">
        <SelectField
          label="Country where you live"
          placeholder="Choose your country"
          value={country}
          disabled={busy}
          options={declarationChoices()}
          onChange={(event) => setCountry(event.currentTarget.value)}
        />
        <CheckboxField label="I am 18 or over." checked={adult} disabled={busy} onChange={(event) => setAdult(event.currentTarget.checked)} />
        <p className="type-meta text-text-tertiary m-0">You declare your country once. Only support can change it later.</p>
        {problem ? <ErrorAlert title="Not saved">{problem}</ErrorAlert> : null}
      </div>
    );
    footer = (
      <>
        {closeButton("Cancel")}
        <Button type="button" disabled={!country || !adult || busy} onClick={() => void declare()}>
          Save and continue
        </Button>
      </>
    );
  } else if (step === "pack") {
    const canQuote = otherBlockers.length === 0 && packLp !== null;
    body = (
      <div className="gap-detail-next grid">
        {otherBlockers.map((blocker) => {
          const message = blockerMessage(blocker);
          return (
            <ErrorAlert key={blocker.code} status="warning" title={message.title}>
              {message.text}
            </ErrorAlert>
          );
        })}
        <fieldset className="m-0 grid gap-detail-next border-0 p-0">
          <legend className="sr-only">Pack</legend>
          {options.packs.map((candidate) => (
            <RadioField
              key={candidate.lp}
              name="redeem-pack"
              value={candidate.lp}
              checked={packLp === candidate.lp}
              disabled={busy || candidate.state !== "available"}
              onChange={() => setPackLp(candidate.lp)}
              label={`${formatLp(candidate.lp)}${candidate.usd !== undefined ? ` for $${candidate.usd} of MINIMA` : ""}`}
              description={packLine(candidate, { open: options.open, blocked: otherBlockers.length > 0, stockReturnsAt: options.stockReturnsAt, available })}
            />
          ))}
        </fieldset>
        <div>
          {options.walletAddress ? <Row label="Payout wallet">{shortHash(options.walletAddress)}</Row> : null}
          {options.nextPayoutRunAt ? <Row label="Next payout run">{formatUtc(options.nextPayoutRunAt)} (estimate)</Row> : null}
          <Row label="How often">One redemption every 7 days.</Row>
        </div>
        {problem ? <ErrorAlert title="No quote">{problem}</ErrorAlert> : null}
        <RefusalBlockers blockers={problemBlockers.filter((blocker) => !otherBlockers.some((shown) => shown.code === blocker.code))} />
      </div>
    );
    footer = (
      <>
        {closeButton("Cancel")}
        <Button type="button" disabled={!canQuote || busy} onClick={() => void getQuote()}>
          See my quote
        </Button>
      </>
    );
  } else if ((step === "quote" || step === "confirm") && held && expired) {
    title = "This quote has expired";
    body = <p className="type-body text-text-primary m-0">{QUOTE_EXPIRED}</p>;
    footer = (
      <>
        {closeButton()}
        <Button type="button" disabled={busy} onClick={() => void getQuote()}>
          Get a new quote
        </Button>
      </>
    );
  } else if (step === "quote" && held) {
    title = "Your quote";
    description = "Step 1 of 2";
    body = (
      <div className="gap-detail-next grid">
        <div className="grid gap-detail-close">
          <p className="m-0 text-3xl font-semibold text-text-primary tabular-nums">{formatMinima(held.quote.minima)}</p>
          <p className="type-meta text-text-secondary m-0">for {formatLp(held.quote.packLp)}</p>
        </div>
        <Countdown held={held} now={now} />
        {held.quote.review ? <Warning>This redemption will be checked by our team before it is paid.</Warning> : null}
        <div>
          <Row label="Payout wallet">
            <span className="font-mono">{options.walletAddress}</span>
          </Row>
          <Row label="LP left after">{formatLp(available - held.quote.packLp)}</Row>
          {options.nextPayoutRunAt ? <Row label="Next payout run">{formatUtc(options.nextPayoutRunAt)} (estimate)</Row> : null}
        </div>
      </div>
    );
    footer = (
      <>
        {closeButton("Cancel")}
        <Button type="button" onClick={() => setStep("confirm")}>
          Continue
        </Button>
      </>
    );
  } else if (step === "confirm" && held) {
    title = "Before you redeem";
    description = "Step 2 of 2";
    body = (
      <div className="gap-detail-next grid">
        {held.lost ? null : <Countdown held={held} now={now} />}
        <WalletWarning options={options} />
        <p className="type-body text-text-primary m-0">You cannot undo this. Once it is on the payout list, the LP is spent.</p>
        <CheckboxField
          label="I understand that this MINIMA is lost if the wallet is deleted or the device fails without a backup."
          checked={acknowledged}
          disabled={busy || held.lost}
          onChange={(event) => setAcknowledged(event.currentTarget.checked)}
        />
        {held.lost ? <ErrorAlert title="No answer">{NO_ANSWER}</ErrorAlert> : null}
      </div>
    );
    footer = held.lost ? (
      <Button type="button" disabled={busy} onClick={() => void redeem()}>
        Try again
      </Button>
    ) : (
      <>
        {closeButton("Cancel")}
        <Button type="button" disabled={!acknowledged || busy} onClick={() => void redeem()}>
          Redeem {formatLp(held.quote.packLp)}
        </Button>
      </>
    );
  } else if (step === "done" && answer) {
    if (answer.status === "held") {
      title = "Your redemption is under review";
      body = <p className="type-body text-text-primary m-0">An admin is checking it before it is paid. Your {formatLp(answer.lp)} is reserved. You can cancel it while it is under review.</p>;
      footer = (
        <>
          {closeButton()}
          <Button type="button" variant="secondary" onClick={() => onCancelHeld(answer)}>
            Cancel and get LP back
          </Button>
        </>
      );
    } else {
      title = "Requested, not paid yet";
      body = (
        <div className="gap-detail-next grid">
          <p className="type-body text-text-primary m-0">
            {formatMinima(answer.minima)} for {formatLp(answer.lp)} is on the payout list. It is paid once the network confirms it.
          </p>
          <RequestedSteps />
          {answer.nextPayoutRunAt ? <p className="type-meta text-text-secondary m-0">Expected payout run: {formatUtc(answer.nextPayoutRunAt)} (estimate)</p> : null}
        </div>
      );
      footer = closeButton();
    }
  } else if (step === "refused") {
    title = "The redemption was not made";
    body = (
      <div className="gap-detail-next grid">
        <p className="type-body text-text-primary m-0">No LP was spent.</p>
        {problem ? <ErrorAlert title="Why">{problem}</ErrorAlert> : null}
        <RefusalBlockers blockers={problemBlockers} />
      </div>
    );
    footer = closeButton();
  }

  return (
    <Modal title={title} description={description} onClose={onClose} closeDisabled={busy} footer={footer}>
      <div className="@container">{body}</div>
    </Modal>
  );
}
