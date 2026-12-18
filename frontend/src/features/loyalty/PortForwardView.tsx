import { Check, X } from "lucide-react";
import { useContext, useState } from "react";
import { CopyableCode } from "../../components/patterns/CopyableCode";
import { ErrorContentState } from "../../components/patterns/ErrorContentState";
import { LoadingState } from "../../components/patterns/LoadingState";
import { useToast } from "../../components/ToastProvider";
import { Button } from "../../components/ui/Button";
import { Disclosure } from "../../components/ui/Disclosure";
import { Pill } from "../../components/ui/Pill";
import { Card } from "../../components/ui/Card";
import { describeLoadFailure } from "../../lib/errors";
import { AuthContext } from "../auth/hooks";
import { confirmRouterMismatch, getPortForward, testPortForward, turnOffPortForward } from "./loyaltyApi";
import { formatCountdown, formatLp, formatUtc } from "./loyaltyFormat";
import type { PortForwardHostKind, PortForwardState, PortForwardStatus } from "./loyaltyTypes";
import { LoyaltyLoadMessage } from "./LoyaltyLoadMessage";
import { PortForwardPath } from "./PortForwardPath";
import { Causes, CopyValue, RouterLink, RuleValues, Section } from "./PortForwardParts";
import { PortForwardSetup, type PortForwardTester } from "./PortForwardSetup";
import { bonusText, dayLabels, PROVIDER_MESSAGE, STATE_LABELS, todayInWords, TURN_OFF_COPY } from "./portForwardFormat";
import { useLoyaltyResource } from "./useLoyaltyResource";

const TONES: Record<PortForwardState, "neutral" | "good" | "warn" | "error"> = {
  not_set_up: "neutral",
  checking: "neutral",
  open: "good",
  lost: "error",
  not_possible: "warn",
};

function stateText(status: PortForwardStatus): string {
  switch (status.state) {
    case "open":
      return "Other Minima nodes can reach this device.";
    case "lost":
      return status.lostSince ? `Port ${status.port} stopped answering at ${formatUtc(status.lostSince)}.` : `Port ${status.port} stopped answering.`;
    case "not_possible":
      return "Other Minima nodes can't reach this device on this network.";
    case "checking":
      return "Waiting for the next check. Checks run every 15 minutes.";
    default:
      return "Not set up";
  }
}

const reachOf = (state: PortForwardState) => (state === "open" ? "open" : state === "lost" || state === "not_possible" ? "closed" : "unknown");

function Today({ status }: { status: PortForwardStatus }) {
  const dayEnd = new Date();
  dayEnd.setUTCHours(24, 0, 0, 0);
  return (
    <Section title="Today">
      <p className="type-title text-text-primary m-0">{todayInWords(status.today, status.bonusLp)}</p>
      <p className="type-meta text-text-tertiary m-0">
        {status.today
          ? `${status.today.reachable} of the ${status.today.needed} checks needed reached this device. There are ${status.today.total} checks a day, one every 15 minutes.`
          : "At least half of the 96 daily checks must reach this device."}{" "}
        The day ends in {formatCountdown(dayEnd.toISOString(), Date.now())} (midnight UTC).
      </p>
      {status.lastCheckAt ? <p className="type-meta text-text-tertiary m-0">Last check: {formatUtc(status.lastCheckAt)}</p> : null}
    </Section>
  );
}

const DAY_WORDS = { earned: "bonus earned", missed: "missed", none: "no checks" } as const;

function LastDays({ status }: { status: PortForwardStatus }) {
  const labels = dayLabels(status.days.length, Date.now());
  return (
    <Section title="Last 14 days" note="A check mark is a day that earned the bonus, a cross a day that missed it, and an empty box a day with no checks.">
      <ol aria-label="Last 14 days" className="m-0 flex list-none flex-wrap gap-detail-close p-0">
        {status.days.map((day, index) => (
          <li key={labels[index]} className="gap-detail-fine flex flex-col items-center" title={`${labels[index]}: ${DAY_WORDS[day]}`}>
            <span className="rounded-loose border-stroke-secondary flex size-7 items-center justify-center border">
              {day === "earned" ? <Check className="text-icon-success size-4" strokeWidth={3} aria-hidden /> : null}
              {day === "missed" ? <X className="text-icon-error size-4" strokeWidth={3} aria-hidden /> : null}
            </span>
            <span className="type-meta text-text-tertiary" aria-hidden>
              {labels[index].split(" ")[0]}
            </span>
            <span className="sr-only">
              {labels[index]}: {DAY_WORDS[day]}
            </span>
          </li>
        ))}
      </ol>
      <p className="type-body text-text-primary m-0">Earned so far: {formatLp(status.earnedLp)}</p>
    </Section>
  );
}

/** Minima page, Port forwarding view (LP-15): guided setup, then status, today, the last 14 days and settings. */
export function PortForwardView() {
  const isAdmin = useContext(AuthContext)?.user?.role === "admin";
  const { showToast } = useToast();
  const resource = useLoyaltyResource(getPortForward, "port-forward", { intervalMs: 60_000 });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [lastResult, setLastResult] = useState<"open" | "closed" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const act = async <T,>(action: () => Promise<T>, failure: string): Promise<T | null> => {
    setBusy(true);
    try {
      const value = await action();
      resource.reload();
      return value;
    } catch (error) {
      showToast({ tone: "error", title: failure, message: error instanceof Error && error.message ? error.message : "Try again later." });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const tester: PortForwardTester = {
    busy,
    testing,
    run: async (hostKind: PortForwardHostKind) => {
      setTesting(true);
      const answer = await act(() => testPortForward(hostKind), "The test could not run");
      setTesting(false);
      setLastResult(answer?.result ?? null);
      return answer?.result ?? null;
    },
  };
  const confirmMismatch = () => void act(confirmRouterMismatch, "The answer could not be saved");
  const turnOff = async () => {
    if ((await act(turnOffPortForward, "Port forwarding could not be turned off")) !== null) setLastResult(null);
  };

  if (resource.state === "loading") return <LoadingState title="Loading port forwarding…" />;
  if (resource.state === "failed") {
    // "Not switched on" and "not connected" keep the LP-06 message every LP screen shares; anything else is a load failure.
    if (resource.failure !== "unavailable") return <LoyaltyLoadMessage failure={resource.failure} />;
    return <ErrorContentState title="Port forwarding unavailable" description={describeLoadFailure(resource.error)} onRetry={resource.reload} />;
  }

  const status = resource.data;
  if (status.state === "not_set_up") {
    return (
      <div className="gap-detail-next grid w-full @container">
        <PortForwardSetup status={status} canChange={isAdmin} tester={tester} onConfirmMismatch={confirmMismatch} />
      </div>
    );
  }

  const hostKind = status.hostKind ?? "home";
  const showCauses = status.state === "lost" || (status.state === "checking" && lastResult === "closed");
  return (
    <div className="gap-detail-next grid w-full @container">
      <Card className="gap-detail-next grid w-full">
        <div className="gap-detail-next flex flex-wrap items-center justify-between">
          <h2 className="type-title text-text-primary m-0">Port forwarding</h2>
          <Pill tone={TONES[status.state]} indicator>
            {STATE_LABELS[status.state]}
          </Pill>
        </div>
        <p className="type-meta text-text-tertiary m-0">
          {status.bonusLp > 0
            ? `${bonusText(status.bonusLp)} while other Minima nodes can reach this device.`
            : "The LP bonus isn't switched on yet. Port forwarding still lets other Minima nodes reach this device."}
        </p>
        <PortForwardPath reach={reachOf(status.state)} hostKind={hostKind} stateText={stateText(status)} />
        {lastResult === "open" && status.state !== "lost" ? (
          <p role="status" className="type-body text-text-success m-0 font-medium">
            It works. Other Minima nodes can reach this device.
          </p>
        ) : null}
        {testing ? <LoadingState title="Testing from outside your network" description="This takes about 25 seconds." /> : null}
        {isAdmin ? (
          <div>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void tester.run(hostKind)}>
              Test again
            </Button>
          </div>
        ) : null}
      </Card>

      {status.addressChanged && hostKind === "home" ? (
        <Section title="This device has a new address">
          <p className="type-body text-text-primary m-0">
            Its address changed from {status.setupAddress} to {status.localAddress}, so your router&apos;s rule points to the old one. Change the device address in
            the rule to:
          </p>
          <CopyableCode value={status.localAddress ?? ""} />
          <div>
            <RouterLink routerAddress={status.routerAddress} />
          </div>
        </Section>
      ) : null}

      {status.state === "not_possible" ? (
        <Section title="Your provider doesn't allow it" note="Your normal daily LP is not affected.">
          <p className="type-body text-text-primary m-0">
            Your internet provider shares one address between several customers, so other nodes can&apos;t reach this device. Ask your provider for a public
            IPv4 address. You can send this message:
          </p>
          <CopyableCode value={PROVIDER_MESSAGE} />
        </Section>
      ) : null}

      {showCauses ? (
        <Section title={`Port ${status.port} is not reachable`} note="The most likely causes first.">
          <Causes
            hostKind={hostKind}
            status={status}
            handlers={{ onShowRule: () => setSettingsOpen(true), onTestAgain: () => void tester.run(hostKind), onConfirmMismatch: confirmMismatch, busy, canChange: isAdmin }}
          />
        </Section>
      ) : null}

      {status.state !== "not_possible" ? <Today status={status} /> : null}
      <LastDays status={status} />

      <Card className="grid w-full">
        <Disclosure title="Address and settings" open={settingsOpen} onToggle={(event) => setSettingsOpen(event.currentTarget.open)}>
          <div className="gap-detail-next grid @xl:grid-cols-2">
            <CopyValue label="Public address" value={status.publicAddress} missing="Not known yet" />
            <CopyValue label="Your router's address" value={hostKind === "home" ? status.routerAddress : null} missing={hostKind === "home" ? "Not found" : "No router on a rented server"} />
          </div>
          <RuleValues hostKind={hostKind} status={status} />
          <p className="type-meta text-text-tertiary m-0">Set up as: {hostKind === "home" ? "At home" : "Rented server"}</p>
          <div className="gap-detail-close grid border-t border-stroke-secondary pt-3">
            <p className="type-body text-text-primary m-0">{TURN_OFF_COPY}</p>
            <div>
              <Button type="button" variant="danger" disabled={busy || !isAdmin} onClick={() => void turnOff()}>
                Turn off
              </Button>
            </div>
            {!isAdmin ? <p className="type-meta text-text-tertiary m-0">Only an admin can change this.</p> : null}
          </div>
        </Disclosure>
      </Card>
    </div>
  );
}
