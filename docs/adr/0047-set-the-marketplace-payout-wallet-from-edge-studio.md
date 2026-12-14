# 0047: Set the Marketplace Payout Wallet From Edge Studio

**Status:** Accepted
**Date:** 2026-12-07

## Context

ADR 0045 kept payout-wallet routes out of Edge Studio: a wallet change needed the owner's "separate authorisation"
on the marketplace website (the marketplace's TC-FR12-18). That authorisation was never defined, so the marketplace
refused every binding and no seller could be paid (live-testing item A15, 2026-12-02). The product owner decided on
2026-12-07 that the wallet should be set from Edge Studio, without an extra step for the seller.

## Decision

- **The node key is the separate authorisation.** Edge Studio signs the marketplace's wallet challenge with its
  node's managed Minima key, the same key that signs quest deliveries. The marketplace pins the key that signed the
  first binding and accepts a later change only with a signature by that key. The installation key alone, which a
  thief could copy, cannot move the wallet.
- **Automatic first binding.** After a listing is published, Edge Studio checks the payout wallet; when none is set it
  binds one of this node's own addresses (`getaddress`, no new key material).
- **Changes in the Wallet page.** **Marketplace payouts** shows the address and, after a change, when payouts to it
  start. Saving an empty field uses this node's own address. Only admins (the marketplace `owner` role) can save.
- **The marketplace's safeguards stay.** A changed wallet is paid only after 24 hours, and the publisher is emailed
  about the change (the marketplace's `docs/DECISIONS-LOG.md`, 2026-12-07).

This replaces ADR 0045's "Payout-wallet routes are not exposed" rule. The rest of ADR 0045 is unchanged.

## Alternatives

- **Email confirmation of each change.** Rejected for now: it needs an email provider on every deployment, and a
  stolen installation key plus access to the seller's email would still be enough.
- **An operator approves each change.** Rejected: it makes the operator decide where a seller's money goes.
- **Any valid wallet signature.** Rejected: a thief can sign for their own wallet, so it would not stop redirection.

## Consequences

- A seller is paid without any wallet setup, as soon as they publish.
- Losing the node key (a reinstall without the Minima backup) also loses the right to change the wallet. The
  marketplace has no operator action to reset a binding yet (docs/TASKS.md).
- The marketplace's `GET /api/publisher/payout-wallet` is read by every role; only the owner role can change it.
