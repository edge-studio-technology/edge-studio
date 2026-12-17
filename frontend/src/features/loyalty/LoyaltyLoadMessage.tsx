import { Link } from "react-router-dom";
import { Button } from "../../components/ui/Button";
import type { LoadFailureKind } from "./loyaltyTypes";

const TITLES: Record<LoadFailureKind, string> = { not_enabled: "Not switched on yet", connect_required: "Not connected", unavailable: "Unavailable" };

/** What an LP part shows instead of a number it does not have (FR-169). */
export function LoyaltyLoadMessage({ failure, onRetry, compact = false }: { failure: LoadFailureKind; onRetry?: () => void; compact?: boolean }) {
  return (
    <div className={compact ? "grid gap-detail-close" : "gap-detail-next grid rounded-md border border-stroke-secondary p-pad-tight"}>
      <p className={`${compact ? "type-title" : "type-body font-medium"} text-text-primary m-0`}>{TITLES[failure]}</p>
      <p className="type-meta text-text-tertiary m-0">
        {failure === "not_enabled" && "Loyalty Points aren't switched on yet."}
        {failure === "connect_required" && (
          <Link to="/integritas" className="underline">
            Connect Integritas to start earning
          </Link>
        )}
        {failure === "unavailable" && "Loyalty Points could not be loaded. We'll try again automatically."}
      </p>
      {failure === "unavailable" && onRetry && !compact ? (
        <div>
          <Button type="button" variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
