import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CopyableCode } from "../../components/patterns/CopyableCode";
import { Button, LinkButton } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import type { PortForwardHostKind, PortForwardStatus } from "./loyaltyTypes";
import { closedCauses, type CauseAction } from "./portForwardFormat";

export function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <Card className="gap-detail-next grid w-full">
      <div className="grid gap-detail-close">
        <h2 className="type-title text-text-primary m-0">{title}</h2>
        {note ? <p className="type-meta text-text-tertiary m-0">{note}</p> : null}
      </div>
      {children}
    </Card>
  );
}

/** A labelled value the owner can copy; a value the app could not find says so instead. */
export function CopyValue({ label, value, missing }: { label: string; value: string | null; missing?: string }) {
  return (
    <div className="grid gap-detail-close">
      <p className="type-meta text-text-secondary m-0">{label}</p>
      {value ? <CopyableCode value={value} /> : <p className="type-body text-text-tertiary m-0">{missing ?? "Not found"}</p>}
    </div>
  );
}

/** Opens the router's own settings page in a new tab. */
export function RouterLink({ routerAddress, variant = "primary" }: { routerAddress: string | null; variant?: "primary" | "secondary" }) {
  if (!routerAddress) {
    return <p className="type-meta text-text-tertiary m-0">Type your router&apos;s address into a browser. It is often 192.168.1.1 or 192.168.0.1.</p>;
  }
  return (
    <LinkButton href={`http://${routerAddress}`} target="_blank" rel="noopener noreferrer" variant={variant} iconEnd={<ExternalLink aria-hidden />}>
      Open router settings
    </LinkButton>
  );
}

/** The forwarding rule, every value copyable. */
export function RuleValues({ hostKind, status }: { hostKind: PortForwardHostKind; status: Pick<PortForwardStatus, "port" | "localAddress"> }) {
  const port = String(status.port);
  return (
    <div className="gap-detail-next grid">
      <p className="type-body text-text-primary m-0 font-medium">Open only {port}. Do not forward any other port.</p>
      <div className="gap-detail-next grid @xl:grid-cols-2">
        {hostKind === "home" ? <CopyValue label="Name" value="Minima" /> : null}
        <CopyValue label="Protocol" value="TCP" />
        {hostKind === "home" ? (
          <>
            <CopyValue label="External port" value={port} />
            <CopyValue label="Internal port" value={port} />
            <CopyValue label="Device address" value={status.localAddress} missing="Not found. Use the address your router lists for this device." />
          </>
        ) : (
          <>
            <CopyValue label="Port" value={port} />
            <CopyValue label="Firewall command (ufw)" value={`sudo ufw allow ${port}/tcp`} />
          </>
        )}
      </div>
    </div>
  );
}

const ACTION_LABELS: Record<Exclude<CauseAction, "open_router" | "open_node">, string> = {
  show_rule: "Check the rule",
  test_again: "Test again",
  confirm_mismatch: "My router shows a different address",
};

type CauseHandlers = { onShowRule: () => void; onTestAgain: () => void; onConfirmMismatch: () => void; busy: boolean; canChange: boolean };

/** Why the port does not answer, most likely first, each with one action. */
export function Causes({ hostKind, status, handlers }: { hostKind: PortForwardHostKind; status: PortForwardStatus; handlers: CauseHandlers }) {
  const run: Record<keyof typeof ACTION_LABELS, () => void> = {
    show_rule: handlers.onShowRule,
    test_again: handlers.onTestAgain,
    confirm_mismatch: handlers.onConfirmMismatch,
  };
  return (
    <ol className="m-0 grid list-decimal gap-detail-next pl-5">
      {closedCauses(hostKind, status).map((cause) => (
        <li key={cause.title} className="grid gap-detail-close">
          <p className="type-body text-text-primary m-0 font-medium">{cause.title}</p>
          <p className="type-meta text-text-tertiary m-0">{cause.text}</p>
          <div>
            {cause.action === "open_router" ? <RouterLink routerAddress={status.routerAddress} variant="secondary" /> : null}
            {cause.action === "open_node" ? (
              <Link to="/node" className="type-meta underline">
                Open the Node tab
              </Link>
            ) : null}
            {cause.action !== "open_router" && cause.action !== "open_node" ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={(cause.action !== "show_rule" && !handlers.canChange) || handlers.busy}
                onClick={run[cause.action]}
              >
                {ACTION_LABELS[cause.action]}
              </Button>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
