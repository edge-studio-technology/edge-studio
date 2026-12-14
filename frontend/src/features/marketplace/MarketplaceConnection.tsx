import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { ErrorText } from "../../components/ui/ErrorText";
import { InputField } from "../../components/ui/InputField";
import { connectMarketplace, disconnectMarketplace, type MarketplaceStatus } from "./marketplaceApi";

const DEFAULT_MARKETPLACE_URL = "https://market.edgestudio.technology";

/** ADR 0049: connects this installation to the marketplace with the key its operator issued, or shows the connection. */
export function MarketplaceConnection({ status, onChange }: { status: MarketplaceStatus; onChange: (next: MarketplaceStatus) => void }) {
  const [url, setUrl] = useState(DEFAULT_MARKETPLACE_URL);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = status.role === "owner";

  async function run(action: () => Promise<MarketplaceStatus>) {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      setKey("");
      onChange(next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The marketplace could not be reached.");
    } finally {
      setBusy(false);
    }
  }

  if (status.source === "env" && !status.configured) {
    return <p className="type-meta text-text-secondary">This installation's environment file sets a marketplace key, but its address is not valid (https only).</p>;
  }

  if (status.configured) {
    return (
      <p className="type-meta text-text-secondary flex flex-wrap items-center gap-detail-close">
        <span>{status.sellerId ? `Connected as seller ${status.sellerId}.` : "Connected."}</span>
        {status.source === "env" ? <span>Set by this installation's environment file.</span> : null}
        {status.source === "app" && isAdmin ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(disconnectMarketplace)}>
            Disconnect
          </Button>
        ) : null}
        {error ? <ErrorText>{error}</ErrorText> : null}
      </p>
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(() => connectMarketplace(url, key));
  }

  return (
    <Card className="gap-detail-next flex w-full max-w-xl flex-col">
      <h2 className="type-heading text-text-primary">Connect to the marketplace</h2>
      {isAdmin ? (
        <form className="gap-detail-next flex flex-col" onSubmit={submit}>
          <p className="type-body text-text-secondary">
            Paste the installation key the marketplace operator gave you. The marketplace checks it before Edge Studio saves it.
          </p>
          <InputField label="Marketplace address" required value={url} onChange={(event) => setUrl(event.target.value)} />
          <InputField label="Installation key" type="password" autoComplete="off" required value={key} onChange={(event) => setKey(event.target.value)} />
          {error ? <ErrorText>{error}</ErrorText> : null}
          <div>
            <Button type="submit" disabled={busy || !key.trim()}>
              Connect
            </Button>
          </div>
        </form>
      ) : (
        <p className="type-body text-text-secondary">An admin can connect this installation with the key from the marketplace operator.</p>
      )}
    </Card>
  );
}
