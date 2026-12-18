import { Check, Cpu, Globe, Router, Server, X } from "lucide-react";
import { Fragment } from "react";
import { cx } from "../../lib/cx";
import type { PortForwardHostKind } from "./loyaltyTypes";

type Reach = "open" | "closed" | "unknown";

function Stop({ icon: Icon, label }: { icon: typeof Globe; label: string }) {
  return (
    <div className="gap-detail-close flex shrink-0 flex-col items-center">
      <span className="rounded-loose border-stroke-secondary flex size-12 items-center justify-center border">
        <Icon className="size-6" />
      </span>
      <span className="type-meta text-text-secondary">{label}</span>
    </div>
  );
}

function Link({ reach }: { reach: Reach }) {
  const line = cx(
    "h-8 w-0 border-l-2 @xl:h-0 @xl:w-full @xl:border-l-0 @xl:border-t-2",
    reach === "open" ? "border-solid border-stroke-success" : "border-dashed",
    reach === "closed" ? "border-stroke-error" : reach === "unknown" ? "border-stroke-secondary" : null,
  );
  return (
    <div className="flex flex-col items-center @xl:mb-6 @xl:min-w-12 @xl:flex-1 @xl:flex-row">
      <span className={line} />
      {reach === "open" ? <Check className="text-icon-success size-5 shrink-0" strokeWidth={3} /> : null}
      {reach === "closed" ? <X className="text-icon-error size-5 shrink-0" strokeWidth={3} /> : null}
      <span className={line} />
    </div>
  );
}

/**
 * Other nodes, the router and this device, joined by a solid line with a check when the port answers and a dashed line
 * with a cross when it does not. Side by side from a 576px card, stacked below. One image for screen readers.
 */
export function PortForwardPath({ reach, hostKind, stateText }: { reach: Reach; hostKind: PortForwardHostKind; stateText: string }) {
  const stops = [
    { icon: Globe, label: "Other nodes" },
    ...(hostKind === "home" ? [{ icon: Router, label: "Your router" }] : []),
    { icon: hostKind === "home" ? Cpu : Server, label: "This device" },
  ];
  const path = stops.map((stop) => stop.label.toLowerCase()).join(", ");
  return (
    <div className="gap-detail-next grid">
      <div role="img" aria-label={`Path from ${path}: ${stateText}`} className="flex flex-col items-center @xl:flex-row @xl:items-center">
        {stops.map((stop, index) => (
          <Fragment key={stop.label}>
            {index > 0 ? <Link reach={reach} /> : null}
            <Stop icon={stop.icon} label={stop.label} />
          </Fragment>
        ))}
      </div>
      <p className="type-body text-text-primary m-0 text-center" aria-hidden>
        {stateText}
      </p>
    </div>
  );
}
