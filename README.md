<p align="center"><img src="public/gremlet.png" width="112" alt="The Gremlet holding a lantern"></p>
<h1 align="center">Gremlyte</h1>
<p align="center">A self-hosted dashboard to see what your AI agents are doing<br>and decide what they can do next.</p>
<p align="center">
  <a href="#quickstart-docker-compose">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#connectors">Connectors</a> ·
  <a href="docs/mcp.md">MCP</a> ·
  <a href="https://gremlyte.com">Website</a>
</p>

![Gremlyte Overview showing agent status, pending approvals, service health, and subscription usage](docs/screenshots/overview.png)

## Features

### See what your agents are doing

See each agent's status, current task, and recent history in one roster, grouped by team. Connect OpenClaw and Paperclip directly, or let agents report over [REST](#ingest-api-bring-any-agent) or [MCP](docs/mcp.md).

### Review actions before they happen

Approve or reject agent requests from one inbox. Actions with external side effects require explicit confirmation. The confirmation tells you what the action will do before you approve it.

![Approval confirmation warning that merging a pull request will trigger a deploy](docs/screenshots/approval-confirmation.png)

### Keep tabs on usage and service health

- See [subscription usage and reset times](docs/plan-limits.md) for Claude, Codex, Copilot, and Cursor.
- Review agent actions and their outcomes in the activity log.
- Monitor service availability and response times, and track open work on a small work board.

<details>
<summary><strong>More screenshots</strong></summary>

**Agents**

![Agent roster grouped by team with current tasks and 24-hour status histories](docs/screenshots/agents.png)

**Approvals**

![Approval inbox with pending requests for a merge, a social post, and other actions](docs/screenshots/approvals.png)

**Activity**

![Activity log showing agent actions and their outcomes, with agent and event filters](docs/screenshots/activity.png)

**Infra**

![Infrastructure view showing online and offline services and their response times](docs/screenshots/infra.png)

</details>

## Quickstart (Docker Compose)

```bash
git clone https://github.com/gremlyte-gremlin/gremlyte.git
cd gremlyte
cp .env.example .env
docker compose up -d
```

This pulls the prebuilt image (amd64 and arm64). To update, run `git pull && docker compose pull && docker compose up -d`. To build from source instead, add `--build` to the `up` command.

Open <http://localhost:3000>. On a fresh install, get the one-time code from `docker compose logs gremlyte` and create the first admin at `/setup`. Existing installs with `DASH_ADMIN_PASSWORD_HASH` import the hash as user `admin` if there are no users. `DASH_SESSION_SECRET` is ignored. Put a TLS reverse proxy in front for anything beyond localhost, and set `DASH_COOKIE_SECURE=true` and `DASH_ALLOWED_HOSTS`. Note that Docker-published ports bypass host firewalls such as ufw: keep `GREMLYTE_BIND=127.0.0.1` when the proxy runs on the same host, otherwise bind to the one interface the proxy uses (or put the proxy on the compose network and publish nothing). See Docker's [packet filtering and firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/) docs.

Without Docker: `npm ci && cp .env.example .env.local && npm run dev` (needs a Redis; set `REDIS_*`).

## Connectors

Open **Settings → Sources** as an admin to add, test, or remove sources. For push sources, copy the generated token when it appears; it cannot be retrieved later. Rotate it from Settings if you lose it. Open **Settings → Infra** to add HTTP checks. For optional OpenClaw subagent hooks, see the [Gremlyte Agent Status plugin](plugins/gremlyte-agent-status/README.md).

Operator-managed sources still work and appear read-only in Settings:

1. **Environment variables** (no file): `OPENCLAW_BASE_URL` + `OPENCLAW_GATEWAY_TOKEN` + `OPENCLAW_AGENTS` (comma-separated agent keys), `PAPERCLIP_BASE_URL` + `PAPERCLIP_API_KEY` + `PAPERCLIP_COMPANY_IDS`. A connector whose address is missing is disabled, and the server log says why.
2. **A config file**: copy `gremlyte.config.example.yaml` to `gremlyte.config.yaml` and mount it read-only (compose has the lines, commented). Path via `GREMLYTE_CONFIG` (`MC_CONFIG` still works). Secrets are `${ENV_VAR}` references; an unset variable stops startup and names the connector. When the file exists it replaces the env-var connectors. `GREMLYTE_INFRA` checks are additive; a YAML check with the same name takes precedence.

The design is in [docs/connectors.md](docs/connectors.md). The plan-limits reporter adapters are based on [pi-plan-limits](https://github.com/bishalr0y/pi-plan-limits) by Bishal Roy ([MIT](reporter/LICENSE-pi-plan-limits)).

## Ingest API: bring any agent

For a publishing workflow, see the [social-post approvals recipe](docs/recipes/social-post-approvals.md).

Using Claude Code, Cursor, or Codex? [Connect with hosted MCP](docs/mcp.md) using your dashboard URL and a source token.

Give each source its own connector and token (`kind: ingest`, `accepts: [agents, activity, approvals]`). The token decides the source; a body can never claim another one. Source tokens allow ingest POSTs, scoped approval check-back, and `/mcp`; they cannot decide approvals. A signed-in session alone cannot ingest.

`POST /api/ingest/{agents|activity|approvals|limits}` with `Authorization: Bearer <token>`. Send one object or `{"items":[...]}` (max 100 items, 256 KB). Re-posting the same `externalId` updates in place for agent and approval records. [Limits reports](docs/plan-limits.md) use provider and account instead. Unknown fields are dropped, strings are length-capped, links must be http(s) or same-origin. The response is `{"accepted": n, "rejected": [{"index": i, "error": "..."}]}`: 200 on partial success, 400 if every item failed.

```bash
# An agent's status (re-post to update; goes STALE if RUNNING and silent too long)
curl -sS -X POST "$GREMLYTE_URL/api/ingest/agents" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"externalId":"claude-code@desktop","name":"Claude Code","team":"Coding","status":"running","task":"refactor auth","tag":"CC","color":4}'

# An activity event
curl -sS -X POST "$GREMLYTE_URL/api/ingest/activity" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"externalId":"deploy-42","agent":"n8n","action":"deploy","detail":"site v42","status":"completed","consequential":true}'

# Something a human must decide
curl -sS -X POST "$GREMLYTE_URL/api/ingest/approvals" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"externalId":"draft-123","title":"Post: launch day","kind":"social_post","body":"Text...","fields":{"platform":"facebook"},"sideEffect":"external","confirmText":"Publishes immediately."}'
```

`status` is free text and is mapped to running / idle / pending / error / done / paused. `color` is 1 to 6. When you approve or reject in the dashboard, the connector's `approvals.decide` template (HTTP call, configured by an admin) tells the source; without one the decision is only recorded here.

Post an approval, then poll `GET /api/ingest/approvals/{externalId}` every 10–30 s with the same `approvals` bearer token, or set a decide webhook. Check-back only returns your source’s status and dashboard decision, not the approval content. `sourceState`, when present, is reported separately and is not permission to proceed.

### Claude Code hook

Report Claude Code as an agent from `~/.claude/settings.json`. This posts `running` when a prompt is submitted and `idle` when Claude stops:

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "curl -sS -m 5 -X POST \"$GREMLYTE_URL/api/ingest/agents\" -H \"Authorization: Bearer $GREMLYTE_TOKEN\" -H \"Content-Type: application/json\" -d '{\"externalId\":\"claude-code\",\"name\":\"Claude Code\",\"team\":\"Coding\",\"status\":\"running\",\"tag\":\"CC\"}' >/dev/null || true" }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "curl -sS -m 5 -X POST \"$GREMLYTE_URL/api/ingest/agents\" -H \"Authorization: Bearer $GREMLYTE_TOKEN\" -H \"Content-Type: application/json\" -d '{\"externalId\":\"claude-code\",\"name\":\"Claude Code\",\"team\":\"Coding\",\"status\":\"idle\",\"tag\":\"CC\"}' >/dev/null || true" }] }]
  }
}
```

Set `GREMLYTE_URL` and `GREMLYTE_TOKEN` in your shell environment.

## Security notes

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

- **Auth is built in and fails closed.** Until an enabled admin exists, dashboard pages redirect to setup and other API calls (except health) return 503. Sessions are kept in SQLite and expire after 12 hours. Login is rate-limited and browser writes are checked for same origin. Behind a trusted reverse proxy set `DASH_TRUSTED_PROXY` to the number of proxies in front of the app so rate limiting can use client IPs. Set `DASH_ALLOWED_HOSTS` to defeat DNS rebinding.
- **Tokens.** Each ingest token is compared by SHA-256 digest in constant time, is used for ingest, scoped check-back, and MCP, and is limited to the kinds it `accepts`. If omitted, a source accepts only agents, activity, and approvals. `DASH_INGEST_TOKEN` accepts those same three kinds and still works on the older script endpoints. Plan limits require a source with `limits` explicitly listed. Use `openssl rand -base64 32` for tokens.
- **Approvals with external side effects.** Items whose `sideEffect` is `external` or `irreversible` return 409 unless the request says `confirmed: true`; the UI sends that only after a second click. A decision is claimed atomically, so a double click makes one upstream call. If the source does not answer in time the item stays `deciding` with a "check status before retrying" note. Only a signed-in session can decide; ingest tokens cannot. Every decision is written to the activity log.
- **Outbound checks.** UI-managed sources and infra checks allow HTTP(S) on private LANs, block link-local/cloud metadata addresses (including DNS results), and do not follow redirects. Approval callback URLs are set by an admin, never supplied by ingest payloads.
- **TLS.** To talk to a gateway with a self-signed certificate, set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. Do not set `NODE_TLS_REJECT_UNAUTHORIZED=0`; it disables verification for every outbound request.
- **Secrets.** UI-managed connector secrets are encrypted in SQLite with AES-256-GCM. Back up `<SQLITE_DATA_DIR>/secret.key` (mode `0600` on POSIX) separately from the database, or set `GREMLYTE_SECRET_KEY` to 32 random bytes encoded as unpadded base64url. Keep that key when restoring. For YAML sources, use environment references; never put secrets in a `NEXT_PUBLIC_` variable.

## Development

```bash
npm ci
npm run dev        # http://localhost:3000
npm run lint       # eslint + the TUI style check
npx tsc --noEmit
npm test           # node:test
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and contribution guidelines.

Stack: Next.js 16 (App Router), TypeScript, Tailwind v4, `ioredis`, Node's built-in `node:sqlite`. `/api/version` reports the version and, when built with `--build-arg BUILD_TIME=...`, the build time.

## Support

For general questions, email [grem-support@gremlyte.com](mailto:grem-support@gremlyte.com).

## License

[GNU AGPL-3.0-only](LICENSE). If you run a modified Gremlyte as a network service, you must offer its source to the users of that service.
