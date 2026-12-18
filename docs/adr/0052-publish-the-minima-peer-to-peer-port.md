# 0052: Publish the Minima Peer-to-Peer Port

**Status:** Accepted
**Date:** 2026-12-18

## Context

Edge Studio published container port `9003` as "Minima peer-to-peer" (OpenProject #1574, LP-15). A Minima node uses five
ports from its base port: base `9001` is peer-to-peer, `9003` and `9004` are MiniDapps (MDS), and base + 4 is RPC.
The backend reaches RPC on `9005`, so the base is `9001`, and the real peer-to-peer port was never published. No
router setting could make an Edge Studio node on a Pi reachable. The product owner confirmed that MiniDapps is not used
on Minima core nodes.

Port-forwarding rewards (LP-15) also need the host's own address and its router's address. The backend runs in a
bridge-networked container and sees neither.

## Decision

- **Publish `${MINIMA_P2P_PORT:-9001}:9001`** and stop publishing `9003`, in `docker-compose.yml`, the release Compose
  generator, and the installer's defaults and port preflight. RPC stays bound to `127.0.0.1`.
- **Existing installs move through an installer rerun.** Image-only updates do not refresh the installed Compose file
  or recreate `minima`, and Update Agent must not rewrite Compose (Update Agent rules). The rerun turns a saved
  `MINIMA_P2P_PORT=9003`, the old default, into `9001` unless the operator passes it explicitly; a custom saved value is
  kept because the operator chose it. The port preflight accepts the old `minima` publication of container port `9003`
  as the installation's own during that rerun.
- **The host port stays configurable, but only `9001` accepts incoming links.** The node advertises its own base port,
  so a remapped host port sends peers to the wrong place. Moving the base port with the host port (`minima_port`) also
  moves RPC off `9005`, which the backend and installer assume; that is left to a later stage.
- **`minima_server` is not set.** With no flag the node already starts accepting incoming links and only downgrades
  itself when it has outbound links and no inbound ones. In Docker the node advertises its bridge address unless
  `minima_host` is set, and the Minima guidance pairs `minima_server` with `minima_host`. Both wait for the opt-in stage
  and confirmation from the Minima core team (spec OQ-39).
- **Desktop editions are unchanged.** Their node listens on `9001` directly; only the OS firewall applies.
- **Host addresses come from one fixed host-agent read.** `GET /network/addresses` (token-checked, no arguments, no
  subprocess) reads the lowest-metric default route from `/proc/net/route` for the router address, and takes the local
  address as the source address the kernel picks for that router (a UDP `connect`, which sends no packet). Unknown
  values are `null`. The backend client accepts only IPv4 strings. Existing installs receive it through the signed
  host-runtime update; the host-agent file is already in its allowlist.

## Consequences

- New installs can accept incoming Minima peers once TCP `9001` is forwarded to the host.
- Existing installs keep publishing `9003` until the installer is rerun.
- No public API route or UI uses the host addresses yet; the port-forwarding page adds them later.

## History

- 2026-12-18: Accepted (#1574, stage 1).
