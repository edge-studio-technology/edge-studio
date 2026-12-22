# 0025: Error State Scope Tiers

**Status:** Accepted
**Date:** 2026-09-22

## Context

Every load failure in the app rendered the same component: `ErrorAlert`, a red-stroked, red-washed
banner with `role="alert"`. It was used at three different scopes at once — a degraded slice of a
working Dashboard, a whole missing table on Wallet / Devices / Workflows / Diagnostics, and
form-level validation — so nothing in the UI distinguished "one metric is stale" from "this list
didn't load."

Three effects compounded on a single backend outage:

- A red-washed box sitting where a table belongs reads as a thrown exception, not as absent data.
  The same absence rendered as `EmptyContentState` reads as "nothing here yet."
- The body text was the raw `TypeError` from `fetch` — `Failed to fetch` — which names nothing an
  operator can act on and is the strongest crash signal on the screen.
- The failure was announced many times over. One unreachable backend produced two banners plus six
  `MetricCard` values in `text-text-error` on the Dashboard alone, implying eight independent
  faults.

The product's actual failure mode is a service being down or restarting — a Pi prototype with a
Minima node, an Integritas API, and host helpers that legitimately go away and come back. That
should read as unavailability, not as the app crashing.

Loading and empty already had a shared, calm content-state vocabulary (`LoadingState`,
`EmptyContentState`, both on the exported `contentStatePanelClass`). Failure did not, so it
borrowed the banner.

## Decision

Error presentation is chosen by **scope** — how much of the surface the failure removed — not by
severity of the underlying cause:

| Scope                                                | Component                                      |
| ---------------------------------------------------- | ---------------------------------------------- |
| A table/list/region has nothing to show               | `ErrorContentState`, in place of that content  |
| Page still works, one slice degraded                  | `ErrorAlert` banner                            |
| Transient action failure                              | toast                                          |
| Per-control validation                                | field `error`                                  |

`ErrorContentState` shares `contentStatePanelClass` with the loading and empty states, so the three
swap cleanly in one slot. Severity is carried by an `AlertCircle` in `icon-error` alone — no fill
wash — because the page is not broken, only empty.

It announces with `role="status"` / `aria-live="polite"`, not `role="alert"`. It replaces content
that was already being awaited, so it is the resolution of a pending `LoadingState` rather than an
interruption; assertive announcement is reserved for the banner, which fires against content the
user is already reading.

Call sites hide the failed content's own toolbar, filter bar, and pager along with it. Leaving them
implies data that isn't there — Wallet's `Showing 0 of 0` under a failed fetch actively asserts an
empty result set, which is a different and wrong claim.

`describeLoadFailure()` (`frontend/src/lib/errors.ts`) maps bare browser transport text
(`Failed to fetch`, `NetworkError…`, `Load failed`, `fetch failed`) to a service-unreachable
sentence and passes everything else through untouched. Real backend messages are already
operator-readable; only the transport layer's own text is not.

Dashboard metric cards that read `Unavailable` use `neutral`, not `error`. The banner above them
already states the failure once.

Bare `LoadingDots` / `SpinnerAlt` / `ErrorText` stay for **inline value placeholders** and per-field
messages — a metric value, a card cell, a QR slot, a form field — where the surrounding layout is
already on screen. Anything that owns a whole content region uses the trio. Several surfaces
(Minima backups, the console whitelist modal, the receive-address dialog, release notes, the update
check) had grown their own bare-spinner/bare-red-text pairing and are folded back onto it.

Every converted surface gets a retry. Where no retry callback existed, the owning component keeps a
`loadAttempt` counter and re-runs its effect; "refresh the page to try again" is not a recovery
path the rest of the app asks for.

## Alternatives rejected

**Recolour `ErrorAlert` (softer tint, or `warning` status) and keep one component.** Leaves
`Failed to fetch` as the body text, so the crash signal survives the restyle; and it would drag the
banner's tone down at the Dashboard call site, where a saturated alert is correct.

**Add a `muted` / `tertiary` tone to `MetricCard` for unavailable values.** `Status` is a shared
union (`app/types.ts`) used by `Pill` and `StatusRow` too, so a new member ripples well past the one
surface that wanted it. `neutral` already removes the false multiplicity; a dedicated muted tone can
follow if the flat-black `Unavailable` proves too assertive in practice.

**Normalize `Failed to fetch` centrally in `lib/api.ts`.** That text is also surfaced in toasts and
`ErrorDetailPanel`, where the literal native message is worth keeping for diagnosis. Mapping at the
presentation call site keeps the raw value intact everywhere else.

## Extension: expected node downtime

While the Minima node starts, syncs, restarts or resyncs, it is expected not to answer, so none of the
error tiers apply. `MinimaStatusBanner` states what the node is doing once, at the top of the Minima
page; cards show "Waiting for node" or greyed-out earlier values, and carry no status pills of their
own. Before this, a resync was announced five times on one page, while a normal start-up showed a red
RPC error and only a small grey pill.

A resync that failed or could not be confirmed stays in the banner as a warning until dismissed, because
a rejected request is never marked recovered and would otherwise be shown until the next resync.

## History

- 2026-12-22: Added the single banner for expected Minima node downtime.
