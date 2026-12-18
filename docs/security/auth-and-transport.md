# Auth And Transport Risks

Related: [SECURITY.md](../../SECURITY.md) · [qa/gaps.md](../qa/gaps.md#auth) · [adr/0010](../adr/0010-security-review-audit-verdict.md)

## Unauthenticated LAN Access (mitigated, residual TLS trust risk)

Risk: On the default HTTPS deploy, browsers do not trust the self-signed certificate. Users must click through a warning. A network attacker could present a different certificate if users are not careful.

Impact: Session theft remains possible on untrusted networks if users accept a malicious certificate; passive sniffing is mitigated by TLS encryption.

Controls (V1):

- Login required for all `/api/*` routes except health, setup, and login.
- HttpOnly + `SameSite=Strict` session cookies with `Secure` on the default HTTPS deploy; token hashes stored in SQLite.
- Single-factor password/PIN is the local-admin control. TOTP was removed in #686.
- Login/setup rate limiting and generic login errors.
- Self-signed TLS encrypts browser-to-Pi traffic by default.
- Nginx adds a restrictive Content Security Policy, clickjacking protection, MIME-sniffing
  protection, and a no-referrer policy to redirects, application responses, proxied responses, and
  errors.

Task 706's production Compose sign-off verified both clean-data onboarding variants, session
persistence and cookie attributes, generic auth failures, setup immutability, disabled TOTP route
responses, nginx headers, and browser CSP compatibility. See
[the recorded sign-off](../reports/v1-auth-sign-off.md).

Residual gap: Self-signed certificates do not prove server identity. Custom trusted certificates or operator-managed reverse-proxy TLS are planned for a later release.

Status: Partially mitigated; see `docs/qa/gaps.md` (GAP-01) for follow-up items (HSTS, custom certs).

## CSRF Posture (accepted V1 residual risk)

V1 intentionally does not use CSRF tokens. Session cookies are `HttpOnly` and
`SameSite=Strict`, and `Secure` in the default HTTPS deployment. Browser mutations use JSON or
multipart bodies rather than simple form bodies.

This is an accepted residual risk for the trusted-LAN, single-admin V1 threat model. Revisit the
decision before public-internet or multi-tenant use, cross-site browser integrations, loosening
`SameSite`, or accepting simple form content types. See
[ADR 0010](../adr/0010-security-review-audit-verdict.md).

Status: Accepted for V1; no CSRF-token follow-up is planned within the current threat model.

## Self-Signed HTTPS UI

Risk: The app is served over HTTPS with an installer-generated self-signed certificate.

Impact: Browsers show security warnings. Users may click through without verifying the certificate, which weakens protection against active man-in-the-middle attacks. Passive LAN sniffing of credentials, cookies, API keys, and seed phrases is mitigated by TLS encryption.

Current Controls:

- Installer generates TLS certificate with SANs for `localhost`, `127.0.0.1`, and the detected LAN IP.
- Nginx terminates TLS; `COOKIE_SECURE=true` on the default Docker deploy.
- Certificates stored under `DATA_DIR/certs`; regenerate with `INTEGRITAS_TLS_FORCE=1 bash scripts/generate-tls-cert.sh` after a LAN IP change.

Plan: Custom certificates and HSTS are out of scope for V1.5.

Status: Mitigated for passive sniffing; residual self-signed trust risk documented.

## Integritas Connect Credentials

Risk: Linking or revoking Integritas Connect is a high-impact mutation. A compromised admin session could link a different account or disrupt proof stamping.

Impact: Service disruption, billing/quota misuse, incorrect stamping under attacker-controlled credentials.

Controls (V1):

- Connect activation (`POST /api/auth/connect/start`, `GET /api/auth/connect/status`) requires an admin session.
- Connect tokens and the derived core API key are stored encrypted in SQLite; never returned to the frontend.
- Device revocation is detected upstream (`DEVICE_REVOKED`) and clears local Connect state.
- Audit events recorded on activation start and revocation.
- The device access token also authenticates Loyalty Points check-ins, daily uptime reports, balance/referral reads, referral binding and loyalty wallet binding; it stays in the backend. Binding a different loyalty wallet applies only after the account holder confirms it on the Integritas website.

Status: Mitigated.

## Data Marketplace Credentials

Risk: `MARKETPLACE_INSTALLATION_KEY` lets its holder list, edit, publish and withdraw the seller's listings and push sources. `MARKETPLACE_DELIVERY_SECRET` lets its holder report heartbeats and change the delivery address buyers are sent to.

Impact: Listing tampering, misleading live status, or buyers sent to an attacker-chosen `https` address (the marketplace accepts only public `https` origins).

Controls (V1):

- The installation key is `.env` deployment configuration, or connected in the app by an admin (ADR 0049): the marketplace checks it first, and the backend stores it in the `settings` table encrypted with `APP_SECRET` (AES-256-GCM). The delivery secret is `.env` only. Neither is returned to the browser or written to logs.
- Marketplace calls use a fixed route allowlist; payout-wallet changes are not exposed. Listing mutations require an admin session.
- The node key signs only marketplace challenges that start with `edge-marketplace-wallet-binding:<seller id>:` or `edge-marketplace-loyalty-link:<seller id>:`, with this installation's own seller id; the loyalty link token is carried to Integritas, never stored or returned.
- The delivery relay compares the secret in constant time and refuses every call while it is unset. The delivery service never holds the installation key.
- The operator can rotate or revoke the installation key on the marketplace.

Residual gap: the delivery relay is not rate-limited (a 256-bit secret is not brute-forceable, but calls still reach the marketplace); `.env` file permissions are not tightened by the installer; every Edge Studio user acts as marketplace `owner` because `admin` is the only local role. See [ADR 0045](../adr/0045-data-marketplace-integration.md).

Status: Mitigated for V1 single-admin use.

## Session Lifecycle On Credential Change

Risk: A stolen or shared session cookie survived the credential change made to lock the attacker
out. Password change and TOTP reset rewrote the stored credential but left every existing session
row valid, so revocation was impossible short of waiting out the 7-day cookie lifetime or deleting
rows by hand.

Impact: An admin who suspects compromise cannot end the attacker's access. Expired session rows also
accumulated in SQLite indefinitely, since the only deletion path was a validation attempt against
that specific row.

Controls:

- `POST /api/auth/settings/password` deletes every session
  for the user on success, including the caller's own, and clear the caller's session cookie on the
  way out. The frontend signs out and returns to the login screen after showing the confirmation.
- Sessions are only revoked once the credential change has actually been applied; a rejected change
  leaves existing sessions alone.
- An hourly backend scheduler (started from `index.ts`, plus one sweep at startup) deletes sessions
  past their absolute expiry, current maximum lifetime or inactivity timeout.

Session policy is stored in SQLite and managed under Settings → Security: maximum age 1–30 days (default 7), authenticated-request inactivity 1–168 hours (default 24). Background polling is activity; this does not track human interaction. Admin saves require the current PIN/password and share the five-failures/15-minute credential limiter. Verification rechecks the credential hash, admin role and caller session before committing. Shorter limits clip stored absolute expiries and remove invalid sessions immediately; increasing limits cannot extend existing expiries or revive sessions already expired under the old policy. Settings, session changes and non-secret audit details commit atomically. Legacy environment values seed once. See [ADR 0041](../adr/0041-separate-deployment-configuration-from-runtime-settings.md).

Residual gap: A new login still does not invalidate other sessions (GAP-09).

Status: **Mitigated (Phase 3, 2026-09-09).** Review finding [9]; GAP-08 and GAP-17.

## `APP_SECRET` Dependency

Risk: Encrypted local secrets (Integritas API key, Connect tokens) can only be decrypted with the same `APP_SECRET` from `.env`. If `APP_SECRET` is lost or changed, stored secrets are unrecoverable. If `.env` leaks together with the database, encrypted secrets can be decrypted.

Impact: Loss of access to saved secrets or compromise when both `.env` and SQLite are obtained.

Plan:

- Preserve `APP_SECRET` during updates.
- Restrict permissions on `/opt/edge-studio/.env`.
- Add backup/restore documentation.
- Consider integrating OS keyring, TPM, age/sops, or user-provided passphrase for stronger production secret handling.

Status: **Mitigated (task 704, 2026-09-17), with production secret storage still open.** The backend
refuses to start before database or background-service initialization when `APP_SECRET` is absent
or empty. `install.sh` generates `openssl rand -hex 32` for a fresh install and preserves existing
values during upgrades. Operator-supplied non-empty values remain accepted by policy; no migration
or secret rotation was added. Production secret design (keyring/TPM/age/sops/passphrase) remains
open and is not in V1.5. See [ADR 0021](../adr/0021-app-secret-fail-closed-without-migration.md).
