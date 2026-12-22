# Connector architecture

Gremlyte accepts agent reports through `ingest` connectors. Create a key in **Settings → Agents** and give it to the agent, or use **Advanced → Custom key** to choose payload scopes and an optional approval callback.

## 1. Connector interface

**Layout:**
- `lib/connectors/{types,registry,config,hub}.ts`
- `lib/connectors/builtin/ingest.ts`

Claude Code, Pi, Gemini, n8n and generic webhooks all use the `ingest` kind. They differ only in config.

```ts
// lib/connectors/types.ts — pure types: no next, db or redis imports, so the
// connectors can run unchanged inside a future edge agent.
export type Status = ReturnType<typeof normalizeStatus>; // from lib/status.ts

export interface RosterAgent {
  id: string;            // `${source}:${externalId}`
  source: string;        // connector instance id
  team: string;
  name: string;
  role?: string;
  status: Status;        // the hub always sets this via normalizeStatus
  rawStatus?: string;
  task?: string;
  lastSignal?: string;   // ISO. The hub applies STALE: RUNNING with no signal for more than staleAfterMin
  href?: string;         // http(s) or a same-origin path only
  tag?: string;          // ≤12 chars, rendered by AgentTag
  color?: 1|2|3|4|5|6;   // index into --color-team-N. Never a CSS string.
  historyKey?: string;   // defaults to id. Legacy keys are kept.
}

export interface ActivityEvent {  // mirrors task_log
  id: string; source: string; agent: string; ts: string;
  action?: string; detail?: string; model?: string;
  status: 'completed'|'failed'|'error'|'blocked'|string;
  consequential?: boolean;
  resource?: { type?: string; id?: string };
  reasoning?: string; before?: string; after?: string;
}

export type SideEffect = 'none' | 'external' | 'irreversible';

export interface ApprovalItem {
  id: string; source: string; ts: string;
  title: string;
  kind: 'generic' | 'social_post' | string;  // unknown kinds use the generic renderer
  level?: 'info'|'warn'|'critical'|'draft';
  body?: string;
  fields?: Record<string, string|number|boolean|null>;
  media?: { url: string; alt?: string }[];   // http(s) only
  state: 'pending'|'deciding'|'approved'|'rejected'|'failed'|'expired';
  decisions: ('approve'|'reject')[];         // [] means informational only
  sideEffect: SideEffect;
  confirmText?: string;
  result?: string;
  decidedAt?: string;
  expiresAt?: string;                        // pending past this reads as 'expired'
  revision?: string;                         // fingerprint of the content; approve must send it back
}

export interface DecideResult {
  state: 'approved'|'rejected'|'failed'|'deciding'; // 'deciding' means the outcome is unknown (timeout)
  result?: string;
}

export interface ConnectorCtx {
  tenantId: string;              // always 'self' when self-hosted
  instanceId: string;
  fetch: typeof fetch;           // wrapped per connector: timeout, redirect:'error', optional per-connector TLS trust
  log(msg: string): void;
  store?: IngestStore;           // reads agent and approval rows posted to /api/ingest/*
}

export interface Connector {
  id: string; kind: string;
  capabilities: {
    agents?:    { list(ctx: ConnectorCtx): Promise<(Omit<RosterAgent,'status'> & { rawStatus: string })[]> };
    activity?:  { list(ctx: ConnectorCtx, o: { limit: number }): Promise<ActivityEvent[]> };
    approvals?: {
      list?(ctx: ConnectorCtx): Promise<ApprovalItem[]>;
      decide?(ctx: ConnectorCtx, item: ApprovalItem, d: 'approve'|'reject', reason?: string): Promise<DecideResult>;
      timeoutMs?: number;
    };
  };
}
export type ConnectorFactory<C = unknown> = (cfg: C, ctx: ConnectorCtx) => Connector;
```

### Ingest and roster

The source posts updates using its key. The hub reads stored reports by source, applies status normalization and staleness, and serves the roster via `GET /api/roster`. That poll samples status history; it is not backfilled.

### Side-effect safety, enforced on the server

- Decisions go to `POST /api/approvals/{id}/decide` with `{decision, reason?, confirmed, revision}`. Approving needs the item's current `revision`; if the content changed since it was shown, the answer is 409 `content changed` and nothing is sent.
- If `sideEffect !== 'none'` and `confirmed !== true`, the server answers **409** and includes `confirmText`.
- The state change is atomic: `UPDATE approvals SET state='deciding' WHERE id=? AND state='pending'`. If 0 rows change, the server answers 409. This prevents a double publish.
- A timeout leaves the item in `deciding`, and a later push from the source resolves it.
- Only a dashboard session can decide. Ingest tokens can't decide, and session users can't ingest.
- Every decision writes an activity event.

### Registry

It is static, with no plugin loader:

```ts
export const FACTORIES = { ingest } as const;
```

## 2. Generic ingest API

`POST /api/ingest/{agents|activity|approvals|limits}` takes `Authorization: Bearer <connector token>`.

- **Token check:** `resolveIngestToken(token)` returns `{tenantId, connectorId, accepts[]}`.
  - Tokens are compared with `timingSafeEqual` on their sha256 digests.
  - A missing or unknown token gets 401. There is no fail-open.
- **Source comes from the token, never from the body.**
- **Legacy token:** `DASH_INGEST_TOKEN` maps to a `legacy` connector that accepts agents, activity, and approvals. Those are also the defaults when `accepts` is omitted. Limits and tasks must be explicitly listed on a connector.
- **Body:** one object, or `{items:[...]}`.
  - Up to 100 items and 256 KB per request.
  - Every field is validated and length-capped, and unknown fields are dropped.
- **Response:** `{accepted, rejected:[{index,error}]}`. A partial success returns 200. If every item fails, it returns 400.
- **Writes are idempotent:** keyed by `(tenant_id, source, externalId)` for existing kinds; limits are keyed by provider and account within the tenant.
- **Status updates:** the source re-posts the same `externalId` with a new `state`.
- **No callback URLs in payloads (SSRF).** Decide URLs come from config only.
- **Tasks have their own route:** `GET` and `POST /api/ingest/tasks`, one object per request. Both boards go through `lib/work.ts`.
  - Agents can't delete, and can't add once a board holds 1,000 items.
  - `created_by` and `updated_by` come from the token, so an agent can tell when another agent wrote a task.

```jsonc
// agents — also the pattern for Claude Code / Pi / Gemini hooks
{ "externalId":"claude-code@pc", "name":"Claude Code", "team":"Coding", "status":"running",
  "task":"refactor auth", "lastSignal":"2026-12-08T14:00:00Z", "tag":"CC", "color":2 }
// activity
{ "externalId":"optional-dedup-id", "agent":"assistant", "action":"deploy", "detail":"...",
  "status":"completed", "consequential":true }
// approvals
{ "externalId":"draft-123", "title":"Post: ...", "kind":"social_post", "body":"...",
  "fields":{"platform":"facebook"}, "decisions":["approve","reject"], "state":"pending",
  "expiresAt":"2026-12-16T18:00:00Z" }   // optional
```

For a publishing workflow, see the [social-post approvals recipe](recipes/social-post-approvals.md).

### Approval check-back

Post an approval, then poll `GET /api/ingest/approvals/{externalId}` every 10–30 s, or set a decide webhook. Use the same bearer token with `approvals` enabled. The lookup is scoped to the token’s tenant and source; other rows look exactly like missing rows (404). The response is not cached and includes `externalId`, `state`, `updatedAt`, and dashboard `decision`, `result`, and `decidedAt` when available. `sourceState` may show a different stored source outcome; only a dashboard-confirmed `state: "approved"` authorizes the action. Existing rows without recorded dashboard provenance do not count as human decisions.

**Expiry.** `expiresAt` is optional and needs a timezone (`Z` or an offset). A request nobody decided by then reads as `state: "expired"`, separate from `rejected`, and can no longer be approved or rejected. A decision made in time stands. Re-posting without `expiresAt` keeps the old deadline; re-posting with a later one reopens the request. No webhook is sent on expiry, so poll if you need to react to it.

**Content.** A source may re-post a pending request with new content, but an approval only counts for the version that was on screen. Content is frozen while a decision is in flight and after it is made. If the source closes and replaces a request mid-decision, the decision is not recorded against the new content.

### Subscription plan limits
A `limits`-scoped ingest source can post a single report or batch. For example:

```json
{"provider":"claude","account":"work","plan":"Pro","fetchedAt":"2026-12-13T12:00:00Z","windows":[{"key":"five_hour","label":"5h","usedPct":42,"resetsAt":"2026-12-13T13:00:00Z"}]}
```

Unlike agent and approval upserts, limits dedupe by `(tenant_id, provider, account)` across sources. Use the current time for `fetchedAt`; reports more than five minutes ahead or 24 hours old are rejected. The server ignores older or equal timestamps for the same account and records the posting connector on accepted updates. Error reports don't replace windows, and are ignored while a good row is fresh. At most 20 threshold alerts are written per request. `GET /api/limits` requires a dashboard session and only returns its tenant's accounts. See [Plan limits](plan-limits.md) for reporter setup; never include provider credentials in a payload.

## 3. Configuration

- **File:** `gremlyte.config.yaml`, mounted read-only. The path comes from `GREMLYTE_CONFIG` (`MC_CONFIG` still works).
- **Why YAML:** it allows comments, and it's the norm for docker-compose users.
- **Secrets:** they are only ever `${ENV}` references. A missing variable is a startup error that names the connector.
- **Defaults:** `${VAR:-default}` is allowed for non-secrets only.
- **No IP addresses or hostnames in code.**
- **No config file present:** use keys from **Settings → Agents**. `GREMLYTE_INFRA` can still define additional checks.

```yaml
version: 1
tenant: self
staleAfterMin: 15
connectors:
  - id: claude-code
    kind: ingest
    token: ${CLAUDE_CODE_INGEST_TOKEN}
    accepts: [agents, activity]
    team: Coding
    color: 4
```

To trust a self-signed certificate for an outbound connection, use `NODE_EXTRA_CA_CERTS`. Don't turn TLS checking off globally.

## 4. Older installs

Removed connector kinds are skipped with a server-log notice in YAML and SQLite. Saved SQLite rows are not modified, and typos still fail validation. Use an ingest key to reconnect agents.

## 5. SaaS readiness (reserved, not built)

- **Tenant ids:** every new or touched record carries `tenant_id`. New Redis keys are named `gremlyte:{tenant}:...`.
- **Secrets stay on the customer side.** The cloud stores only hashed ingest tokens and sessions.
- **Rules that keep this possible:**
  - Connectors import nothing from next, db or redis.
  - `resolveIngestToken` is the only seam where tokens are looked up.
  - The source always comes from the token.
  - Record ids are always `(tenant, source, externalId)`.
  - Caches and TLS trust are per instance, never module-global.
  - Config is loaded through `getConfig(tenantId)`.

## 6. Out of scope

- Plugin loaders, dynamic import, or user-supplied connector code.
- A webhook mapping DSL.
- SSE or websockets.
- Per-agent task permissions: every key that accepts `tasks` shares the whole Work board.
- Replacing Redis or SQLite.
- RBAC or multiple users.
- The SaaS control plane, billing, and the edge agent itself.
