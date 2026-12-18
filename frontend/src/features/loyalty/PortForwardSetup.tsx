import { Check } from "lucide-react";
import { useState } from "react";
import { LoadingState } from "../../components/patterns/LoadingState";
import { Button } from "../../components/ui/Button";
import { CheckboxField } from "../../components/ui/CheckboxField";
import { RadioField } from "../../components/ui/RadioField";
import { cx } from "../../lib/cx";
import type { PortForwardHostKind, PortForwardStatus } from "./loyaltyTypes";
import { PortForwardPath } from "./PortForwardPath";
import { Causes, CopyValue, RouterLink, RuleValues, Section } from "./PortForwardParts";
import { bonusText, stepsFor } from "./portForwardFormat";

export type PortForwardTester = { busy: boolean; testing: boolean; run: (hostKind: PortForwardHostKind) => Promise<"open" | "closed" | null> };

function Steps({ hostKind, current }: { hostKind: PortForwardHostKind; current: number }) {
  return (
    <ol aria-label="Setup steps" className="m-0 flex list-none flex-wrap gap-detail-next p-0">
      {stepsFor(hostKind).map((step, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={step.id} aria-current={active ? "step" : undefined} className={cx("type-meta gap-detail-close flex items-center", active ? "text-text-primary font-semibold" : "text-text-tertiary")}>
            <span className="rounded-full border-stroke-secondary flex size-6 items-center justify-center border">
              {done ? <Check className="text-icon-success size-4" aria-hidden /> : index + 1}
            </span>
            {/* On a narrow card only the current step shows its name. */}
            <span className={active ? undefined : "sr-only @xl:not-sr-only"}>
              {step.name}
              {done ? <span className="sr-only"> (done)</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Before setup: what it earns, how long it takes and what it needs, then the guided steps (LP-15). */
export function PortForwardSetup({
  status,
  canChange,
  tester,
  onConfirmMismatch,
}: {
  status: PortForwardStatus;
  canChange: boolean;
  tester: PortForwardTester;
  onConfirmMismatch: () => void;
}) {
  const [started, setStarted] = useState(false);
  const [hostKind, setHostKind] = useState<PortForwardHostKind>(status.hostKind ?? "home");
  const [current, setCurrent] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [result, setResult] = useState<"open" | "closed" | null>(null);
  const steps = stepsFor(hostKind);
  const step = steps[current].id;
  const goTo = (id: (typeof steps)[number]["id"]) => setCurrent(steps.findIndex((candidate) => candidate.id === id));

  const test = async () => setResult(await tester.run(hostKind));

  return (
    <>
      <Section title="Port forwarding" note="Let other Minima nodes reach this one through port 9001.">
        <dl className="m-0 grid gap-detail-next @xl:grid-cols-3">
          <div className="grid gap-detail-close">
            <dt className="type-meta text-text-secondary">Earns</dt>
            <dd className="type-title text-text-primary m-0">{bonusText(status.bonusLp)}</dd>
          </div>
          <div className="grid gap-detail-close">
            <dt className="type-meta text-text-secondary">Takes</dt>
            <dd className="type-body text-text-primary m-0">About 10 minutes, once</dd>
          </div>
          <div className="grid gap-detail-close">
            <dt className="type-meta text-text-secondary">You need</dt>
            <dd className="type-body text-text-primary m-0">Your router&apos;s settings, or your server&apos;s firewall</dd>
          </div>
        </dl>
        <p className="type-meta text-text-tertiary m-0">
          A day counts when at least half of the 96 daily checks reach this device and it was online that day. Your normal daily LP does not depend on it.
        </p>
        <PortForwardPath reach="unknown" hostKind={hostKind} stateText="Not set up" />
        {!started ? (
          <div>
            <Button type="button" disabled={!canChange} onClick={() => setStarted(true)}>
              Set up port forwarding
            </Button>
            {!canChange ? <p className="type-meta text-text-tertiary m-0 mt-2">Only an admin can set this up.</p> : null}
          </div>
        ) : null}
      </Section>

      {started ? (
        <Section title={`Step ${current + 1} of ${steps.length}: ${steps[current].name}`}>
          <Steps hostKind={hostKind} current={current} />

          {step === "check" ? (
            <div className="gap-detail-next grid">
              <fieldset className="m-0 grid gap-detail-close border-0 p-0">
                <legend className="type-body text-text-primary mb-2 font-medium">Where does this device run?</legend>
                <RadioField name="pf-host-kind" label="At home" description="Behind your own internet router." checked={hostKind === "home"} onChange={() => setHostKind("home")} />
                <RadioField
                  name="pf-host-kind"
                  label="Rented server"
                  description="A server you rent from a hosting provider, with its own public address."
                  checked={hostKind === "server"}
                  onChange={() => setHostKind("server")}
                />
              </fieldset>
              <p className="type-meta text-text-tertiary m-0">Edge Studio found these addresses for you.</p>
              <div className="gap-detail-next grid @xl:grid-cols-2">
                <CopyValue label="This device's address" value={status.localAddress} />
                {hostKind === "home" ? <CopyValue label="Your router's address" value={status.routerAddress} /> : null}
              </div>
            </div>
          ) : null}

          {step === "router" ? (
            <div className="gap-detail-next grid">
              <p className="type-body text-text-primary m-0">
                Open your router&apos;s settings and sign in. The password is often on a label on the router. Look for a page called Port forwarding,
                Virtual server or NAT.
              </p>
              <div>
                <RouterLink routerAddress={status.routerAddress} />
              </div>
            </div>
          ) : null}

          {step === "rule" ? (
            <div className="gap-detail-next grid">
              <p className="type-body text-text-primary m-0">
                {hostKind === "home"
                  ? "Add a rule with these values, then save it."
                  : "Allow incoming connections in the server's firewall, and in your hosting provider's firewall if it has one."}
              </p>
              <RuleValues hostKind={hostKind} status={status} />
            </div>
          ) : null}

          {step === "test" ? (
            <div className="gap-detail-next grid">
              <p className="type-body text-text-primary m-0">Integritas now tries to reach port {status.port} from outside your network.</p>
              <CheckboxField
                label="I agree that Integritas stores the public IP address of this connection and connects to it every 15 minutes to check the port."
                description="Turning port forwarding off deletes the stored address."
                checked={agreed}
                disabled={tester.busy}
                onChange={(event) => setAgreed(event.currentTarget.checked)}
              />
              {tester.testing ? <LoadingState title="Testing from outside your network" description="This takes about 25 seconds." /> : null}
              {!tester.testing && result === "open" ? (
                <p role="status" className="type-body text-text-success m-0 font-medium">
                  It works. Other Minima nodes can reach this device.
                </p>
              ) : null}
              {!tester.testing && result === "closed" ? (
                <div className="gap-detail-next grid">
                  <p role="status" className="type-body text-text-error m-0 font-medium">
                    Port {status.port} is not reachable yet. The most likely causes first:
                  </p>
                  <Causes
                    hostKind={hostKind}
                    status={status}
                    handlers={{ onShowRule: () => goTo("rule"), onTestAgain: () => void test(), onConfirmMismatch, busy: tester.busy, canChange }}
                  />
                </div>
              ) : null}
              <div>
                <Button type="button" disabled={!agreed || tester.busy || !canChange} onClick={() => void test()}>
                  {result ? "Test again" : `Test port ${status.port}`}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="gap-detail-next flex">
            {current > 0 ? (
              <Button type="button" variant="secondary" disabled={tester.busy} onClick={() => setCurrent(current - 1)}>
                Back
              </Button>
            ) : null}
            {current < steps.length - 1 ? (
              <Button type="button" onClick={() => setCurrent(current + 1)}>
                Next
              </Button>
            ) : null}
          </div>
        </Section>
      ) : null}
    </>
  );
}
