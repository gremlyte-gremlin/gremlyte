# Security policy

Report vulnerabilities privately by email to [grem-security@gremlyte.com](mailto:grem-security@gremlyte.com), or through GitHub's **Report a vulnerability** button on the repository's Security tab. Do not open a public issue, pull request, or discussion for a vulnerability. Include the affected version, component, impact, and enough detail to reproduce it. Redact credentials, personal data, and other secrets.

This policy covers the Gremlyte app, its API, and the plan-limits reporter. Only the latest Gremlyte release receives security fixes.

## What to expect

- We acknowledge reports within 3 business days.
- We aim to fix critical and high-severity issues within 30 days, and others within 90 days, and we'll keep you posted along the way.
- We credit reporters in the release notes unless you ask us not to.

## Out of scope

- Deployments that ignore the documented hardening: no TLS beyond localhost, the app port published on 0.0.0.0 without a proxy, `DASH_ALLOWED_HOSTS` unset on a public host, or `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- Vulnerabilities in third-party gateways, agents or connectors (report those upstream).
- Denial of service through traffic volume. For general support, email [grem-support@gremlyte.com](mailto:grem-support@gremlyte.com).

## How Gremlyte protects itself

- **Auth is built in and fails closed.** Until an enabled admin exists, dashboard pages redirect to setup and other API calls (except health) return 503. Sessions are kept in SQLite and expire after 12 hours. Login is rate-limited and browser writes are checked for same origin. Behind a trusted reverse proxy set `DASH_TRUSTED_PROXY` to the number of proxies in front of the app so rate limiting can use client IPs. Set `DASH_ALLOWED_HOSTS` to defeat DNS rebinding.
- **Tokens.** Each ingest token is compared by SHA-256 digest in constant time, is used for ingest, scoped check-back, and MCP, and is limited to the kinds it `accepts`. If omitted, a source accepts only agents, activity, and approvals. `DASH_INGEST_TOKEN` accepts those same three kinds and still works for legacy `POST /api/activity` scripts. Plan limits require a source with `limits` explicitly listed. Use `openssl rand -base64 32` for tokens.
- **Approvals with external side effects.** Items whose `sideEffect` is `external` or `irreversible` return 409 unless the request says `confirmed: true`; the UI sends that only after a second click. A decision is claimed atomically, so a double click makes one upstream call. If the source does not answer in time the item stays `deciding` with a "check status before retrying" note. Only a signed-in session can decide; ingest tokens cannot. Every decision is written to the activity log.
- **Outbound checks.** UI-managed sources and infra checks allow HTTP(S) on private LANs, block link-local/cloud metadata addresses (including DNS results), and do not follow redirects. Approval callback URLs are set by an admin, never supplied by ingest payloads.
- **TLS.** To trust a self-signed certificate for an outbound connection, set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. Do not set `NODE_TLS_REJECT_UNAUTHORIZED=0`; it disables verification for every outbound request.
- **Secrets.** UI-managed connector secrets are encrypted in SQLite with AES-256-GCM. Back up `<SQLITE_DATA_DIR>/secret.key` (mode `0600` on POSIX) separately from the database, or set `GREMLYTE_SECRET_KEY` to 32 random bytes encoded as unpadded base64url. Keep that key when restoring. For YAML sources, use environment references; never put secrets in a `NEXT_PUBLIC_` variable.
