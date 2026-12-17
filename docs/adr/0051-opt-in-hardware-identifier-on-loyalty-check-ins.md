# 0051: Opt-in Hardware Identifier on Loyalty Check-ins

**Status:** Accepted
**Date:** 2026-12-17

## Context

Loyalty Points (FR-148, OpenProject #1569) asks Edge Studio to send a hardware identifier, the MAC address of the
host's main network interface, so Integritas can recognise a reinstall or a second account on the same hardware. The
device ID alone is a random value made at install, so it changes on reinstall.

Edge Studio's rules forbid collecting MAC addresses and other stable hardware identifiers by default. The backend runs
in a bridge-networked container and sees only a Docker veth address, not the host's interfaces. The desktop edition
has no host agent.

## Decision

- **Opt-in, off by default.** An admin turns it on in the Minima page's Rewards view. Edge Studio stores only the
  consent flag (`loyalty.hardwareIdConsent` in `settings`); turning it on or off is audited. Consent lives in Edge
  Studio, where the address is read, not on the Integritas profile.
- **Read by the host agent through one fixed path.** `GET /identity/hardware` (token-checked, no arguments) reads
  `/sys/class/net/eth0/address`, falling back to `wlan0`, skips locally administered and all-zero addresses, and
  answers one lowercase `aa:bb:cc:dd:ee:ff` or `none`. No generic file or interface access is added. Existing installs
  receive it through the signed host-runtime update; the host-agent file is already in its allowlist.
- **Check-ins only.** The address goes in the `hardwareId` field of `POST /api/loyalty/checkin`, not at device link,
  so the device-flow authorisation is unchanged.
- **Read once per backend process.** A definite answer (an address or `none`) is kept in memory; a failed or
  unsupported read (an older host agent answering 404, a timeout) is retried at the next check-in, so a host-runtime
  update takes effect without a restart. Withdrawing consent clears it.
- **Nothing is sent** without consent, without a configured host agent, on the desktop platform, or when the host agent
  answers `none` or fails.
- **Never logged.** The address is not persisted, returned by any route, or written to logs: `redactDeep()` blanks any
  `hardwareId` key, and the host-capability debug log omits this path's payload.
- **Integritas keeps a keyed hash.** It stores `v1:` + HMAC-SHA256 of the normalised address under a server-only key
  (`LOYALTY_HARDWARE_KEY`) for 12 months, never the address.

## Alternatives rejected

- **Default on.** Conflicts with the rule against stable identifiers by default and needs a privacy notice first.
- **Reading the MAC in the backend container** (host networking or a `/sys` mount). Widens the backend's host access
  for one value.
- **Hashing on the device.** A device-side key would be the same on every install and so add nothing; the keyed hash
  needs a secret the device does not hold.
- **Sending it at device link.** Touches the Integritas Connect device flow for no extra signal; the first check-in
  follows within minutes.

## Consequences

- A determined user can change both the MAC address and the device ID; this is a signal for review, not proof.
- Hosts whose built-in Ethernet is not named `eth0` and whose Wi-Fi is not `wlan0` send nothing.
- A future version of the hash (key rotation) needs a new prefix; older `v1:` values stop matching.
