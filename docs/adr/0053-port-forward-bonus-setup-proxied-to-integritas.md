# 0053: Port-Forward Bonus Setup Proxied to Integritas

**Status:** Accepted
**Date:** 2026-12-18

## Context

LP-15 (OpenProject #1574, stage 2) adds a guided port-forwarding setup that earns a daily Loyalty Points bonus while
other Minima nodes can reach the device on TCP `9001`. The reachability prober runs outside the user's network and is
operated by the Integritas (UMS) team. Integritas also owns the opt-in, the device's public IP address, the 15-minute
checks and scoring. Edge Studio knows things Integritas cannot see: the host's LAN address and router address (host
agent, [ADR 0052](./0052-publish-the-minima-peer-to-peer-port.md)) and whether the device sits at home or on a rented
server. No automatic VPS detection exists in this stage.

## Decision

- **The backend proxies three device-authenticated Integritas routes** (`GET /api/loyalty/port-forward`, `POST …/test`,
  `POST …/off`) under its own `/api/loyalty/port-forward*` routes, with the same token refresh and LP-06 refusal mapping
  as the other loyalty reads. Reading is open to any signed-in user; test and turn-off are admin only.
- **Consent travels with the test.** `POST …/test` requires `agreed: true` before the backend calls Integritas, which
  then stores the public IP it sees as the request's source address. `POST …/off` asks Integritas to delete it.
- **The owner picks the host kind** ("At home" or "Rented server") in step 1; it is sent as `hostKind` with the test.
- **Edge Studio keeps only local setup facts in its SQLite settings**: the LAN address at the last passing test
  (`setupAddress`), the host kind, and the owner's confirmation that the router's internet (WAN) address differs from
  the public one. Turning off deletes all three. `addressChanged` is `localAddress !== setupAddress` while set up, so the
  page can say the router rule points to an old address.
- **"Not possible on this network" from a local confirmation.** The host agent cannot read the router's WAN address,
  so the comparison with Integritas's `publicAddress` is made by the owner: the "provider doesn't allow it" cause offers
  one button, and the backend then reports `not_possible` (FR-135) until a later test passes or the bonus is turned
  off. Integritas may also report `not_possible` itself (IPv6 only, refused endpoint).
- **The bonus amount comes from Integritas** (`bonusLp`). While it is configured to 0 the page says "Bonus not switched
  on yet" instead of "+0 LP".

## Consequences

- Edge Studio holds no public IP address; it stays at Integritas from consent until turn-off.
- An older host agent without `GET /network/addresses`, or the desktop edition, shows the addresses as not found and
  the owner looks them up.
- If the host agent later reads the router's WAN address, the CGNAT comparison can run without the owner's button.

## History

- 2026-12-18: Accepted (#1574, stage 2).
