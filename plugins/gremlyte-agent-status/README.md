# gremlyte-agent-status Plugin

OpenClaw plugin that listens to the real `subagent_spawned` and `subagent_ended`
plugin hooks and reports agent status to Redis for the Gremlyte
dashboard.

## What it does

- On `subagent_spawned`: records the spawned agent's `childSessionKey -> agentId`
  mapping in memory, then runs `redis-agent.sh set-state <agentId> running "<label>"`.
- On `subagent_ended`: looks up the agent by `targetSessionKey` (the hook does
  not include `agentId` directly) and runs
  `redis-agent.sh set-state <agentId> idle` (or `error` if `event.outcome === "error"`).
- If the plugin was loaded after a subagent already started (no matching spawn
  event seen), the end event is skipped rather than guessed at.

This plugin does **not** talk to Redis directly. It shells out to
`redis-agent.sh`, which is the single tested, verified source of truth for the
`agent:<agentId>:state` Redis hash schema (`status`, `task`, `last_active`
fields consumed by the built-in OpenClaw connector).

## Configuration

Default script path: `~/.openclaw/workspace/scripts/redis-agent.sh` (the OpenClaw user's home).

The main agent is reported under the key `main`; set `mainAgentKey` to match its key in `gremlyte.config.yaml`.

Override via plugin config in `openclaw.json` if needed:

```json
{
  "plugins": {
    "entries": {
      "gremlyte-agent-status": {
        "config": { "redisAgentScript": "/custom/path/to/redis-agent.sh" }
      }
    }
  }
}
```

This optional plugin requires a compatible `redis-agent.sh` helper on the OpenClaw host; the dashboard and this plugin do not ship that helper. It must implement the commands described here and write the `agent:<agentId>:state` Redis hashes. Without the helper, use the dashboard’s OpenClaw connector or the generic [ingest API](../../README.md#ingest-api-bring-any-agent) instead.

## How to wire it in

From the Gremlyte checkout, install the local plugin:

```sh
openclaw plugins install ./plugins/gremlyte-agent-status
```

If you use a `plugins.allow` list, add `gremlyte-agent-status`, then restart the Gateway.

## Upgrading from mission-control-agent-status

When replacing an older copy, update the plugin path and change the ID to `gremlyte-agent-status` in `plugins.allow` and `plugins.entries`. Remove the old entry and restart the Gateway. Existing installations can keep using their installed copy.

`redis-agent.sh` is your own script: it receives the subagent id and label as separate arguments (no shell), and must treat them as data, never `eval` them.

## Manual test

Spawn any subagent, then check its Redis hash directly:

```bash
bash ~/.openclaw/workspace/scripts/redis-agent.sh status <agent-key>
```

Expected output while running:

```text
status
running
task
<label or task description>
last_active
2026-08-20T21:00:00Z
```

And after the subagent ends:

```text
status
idle
last_active
2026-08-20T21:05:00Z
```

## License

MIT
