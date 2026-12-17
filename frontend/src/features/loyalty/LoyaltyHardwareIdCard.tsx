import { useCallback, useContext, useEffect, useState } from "react";
import { ErrorContentState } from "../../components/patterns/ErrorContentState";
import { LoadingState } from "../../components/patterns/LoadingState";
import { Card } from "../../components/ui/Card";
import { SwitchField } from "../../components/ui/SwitchField";
import { getJson, postJson } from "../../lib/api";
import { describeLoadFailure } from "../../lib/errors";
import { AuthContext } from "../auth/hooks";

type HardwareIdConsent = { enabled: boolean; supported: boolean };

const PATH = "/api/loyalty/hardware-id";

/** Rewards view, FR-148: opt-in to sending the host's MAC address with loyalty check-ins. Off by default; admins change it. */
export function LoyaltyHardwareIdCard() {
  const isAdmin = useContext(AuthContext)?.user?.role === "admin";
  const [consent, setConsent] = useState<HardwareIdConsent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    getJson<HardwareIdConsent>(PATH)
      .then(setConsent)
      .catch((error: unknown) => setLoadError(describeLoadFailure(error)));
  }, []);
  useEffect(load, [load]);

  const change = async (enabled: boolean) => {
    setBusy(true);
    setSaveError(null);
    try {
      setConsent(await postJson<HardwareIdConsent>(PATH, { enabled }));
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : "The setting could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="gap-detail-next grid w-full">
      <div className="grid gap-detail-close">
        <h2 className="type-title text-text-primary m-0">Hardware identifier</h2>
        <p className="type-meta text-text-tertiary m-0">
          Sends this device&apos;s network hardware address (MAC address) with each check-in, so Integritas can recognise a reinstall or a second account on
          the same hardware. Integritas keeps only a keyed fingerprint of it, for 12 months, never the address itself. Edge Studio does not store it. Off
          unless you turn it on.
        </p>
      </div>
      {loadError ? <ErrorContentState title="Setting unavailable" description={loadError} onRetry={load} /> : null}
      {!loadError && !consent ? <LoadingState /> : null}
      {consent ? (
        <>
          <SwitchField
            label="Send hardware identifier with check-ins"
            checked={consent.enabled}
            disabled={busy || !isAdmin || (!consent.supported && !consent.enabled)}
            onChange={(event) => void change(event.currentTarget.checked)}
            description={
              !consent.supported
                ? "Not available here: it needs the Raspberry Pi host agent, so nothing is sent."
                : !isAdmin
                  ? "Only an admin can change this."
                  : undefined
            }
          />
          {saveError ? (
            <p role="status" className="type-meta text-text-error m-0">
              {saveError}
            </p>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
