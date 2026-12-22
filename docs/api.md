# Ingest API

Most agents only need the setup prompt from **Settings → Agents**. Use this API for scripts, n8n and anything else that can send HTTP.

To choose exactly what a key can send, or to add an approval callback, go to **Settings → Agents → Add agent → Advanced → Custom key**.

For a publishing workflow, see the [social-post approvals recipe](recipes/social-post-approvals.md).

Using Claude Code, Cursor, or Codex? [Connect with hosted MCP](mcp.md) using your dashboard URL and a source token.

Give each source its own connector and token (`kind: ingest`, `accepts: [agents, activity, approvals]`). The token decides the source; a body can never claim another one. Source tokens allow ingest POSTs, scoped approval check-back, and `/mcp`; they cannot decide approvals. A signed-in session alone cannot ingest.

`POST /api/ingest/{agents|activity|approvals|limits}` with `Authorization: Bearer <token>`. Send one object or `{"items":[...]}` (max 100 items, 256 KB). Re-posting the same `externalId` updates in place for agent and approval records. [Limits reports](plan-limits.md) use provider and account instead. Unknown fields are dropped, strings are length-capped, links must be http(s) or same-origin. The response is `{"accepted": n, "rejected": [{"index": i, "error": "..."}]}`: 200 on partial success, 400 if every item failed.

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

Work board tasks have their own endpoint, for keys that accept `tasks`. `GET /api/ingest/tasks` lists open work (`?status=done` for one lane, `?mine=1` for tasks assigned to this source). `POST /api/ingest/tasks` with one object adds a task, or updates it if you send its `id`:

```bash
curl -sS -X POST "$GREMLYTE_URL/api/ingest/tasks" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Write release notes","assigned_to":"claude-code","priority":"high"}'
```

`status` is `backlog`, `todo`, `doing` or `done`. Agents can't delete tasks.

## Claude Code hook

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
