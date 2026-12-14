// A15: where the marketplace pays this seller's earnings, on the Wallet page. The first payout wallet is this node's
// own address, set automatically at the first publish; a change is made here and signed by this node's key, which
// the marketplace accepts only from the node that set the wallet first. A changed wallet is paid after 24 hours.
import { useCallback, useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { InputField } from "../../components/ui/InputField";
import {
  getMarketplaceStatus,
  getPayoutWallet,
  setPayoutWallet,
  type PayoutWallet,
} from "./marketplaceApi";

export function MarketplacePayoutWallet() {
  const [configured, setConfigured] = useState(false);
  const [wallet, setWallet] = useState<PayoutWallet | null>(null);
  const [address, setAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setWallet(await getPayoutWallet());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not read the payout wallet.");
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        if (!(await getMarketplaceStatus()).configured) return;
      } catch {
        return; // no marketplace module answer: nothing to show here
      }
      setConfigured(true);
      await load();
    })();
  }, [load]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await setPayoutWallet(address.trim() || undefined);
      setAddress("");
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the payout wallet.");
    } finally {
      setSaving(false);
    }
  }

  if (!configured) return null;
  const waiting =
    wallet?.payableFrom && Date.parse(wallet.payableFrom) > Date.now() ? wallet.payableFrom : null;
  return (
    <Card className="flex w-full flex-col gap-3">
      <h2 className="type-title m-0">Marketplace payouts</h2>
      {wallet?.address ? (
        <p className="m-0">
          Marketplace earnings are paid to <code className="break-all">{wallet.address}</code>.
          {waiting
            ? ` Payouts to this address start after ${new Date(waiting).toLocaleString()}.`
            : null}
        </p>
      ) : wallet ? (
        <p className="m-0">
          No payout wallet yet. This node&apos;s own address is set when you first publish a
          listing, or now with Save.
        </p>
      ) : null}
      <InputField
        label="New payout address"
        description="Leave empty to use this node's own address. A change is signed by this node and paid after 24 hours."
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        error={error ?? undefined}
        placeholder="Mx… or 0x…"
      />
      <Button className="self-end" onClick={() => void save()} disabled={saving}>
        Save payout wallet
      </Button>
    </Card>
  );
}
