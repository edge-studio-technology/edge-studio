# 0048: Attach a Stamped Reading as a File Listing's Data File

**Status:** Accepted
**Date:** 2026-12-08

## Context

Until now, a Dataset/File listing's data file was uploaded by hand in My listings (ADR 0046). A seller had to find a
file for data that Edge Studio already collects. A file Edge Studio did not stamp also cannot be checked by a buyer:
its fingerprint is not on chain, while the marketplace sells verified data. This came up in the production smoke test
on 2026-12-08, where publishing was refused with "Upload the listing's data file before publishing it".

## Decision

- **The data file is a stamped reading.** Edge Studio attaches the newest reading of the listing's source whose
  Integritas proof is ready (on chain). The file is rebuilt from the reading exactly as stamped, the same way as the
  proof ZIP's source file. It is attached only when its SHA3-256 equals the stamped hash, so the buyer can verify it.
- **When.** Edge Studio attaches it when a file draft is created, and again at publish if the draft still has none.
  **Use newest reading** on the listing replaces it. Publishing is refused only when the source has no stamped reading.
- **No manual upload.** The upload control and route are removed.
- **One reading per file.** A dataset built from a time range of readings is not part of this decision.

## Alternatives considered

- **Keep manual upload beside it.** Rejected: a file Edge Studio did not stamp cannot be verified by the buyer.
- **The reading at the draft's creation time, also for older drafts.** Rejected: the marketplace does not give Edge
  Studio a draft's creation time, and the newest reading at publish is what the seller sees.

## Consequences

- A file listing sells one reading, small but verifiable. Selling a range of readings needs a new decision.
- A reading that cannot be rebuilt (a camera image deleted since) is skipped for the next newest.
- Files uploaded by hand before this change stay until **Use newest reading** replaces them.
