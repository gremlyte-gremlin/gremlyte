# Use Gremlyte with MCP

Gremlyte hosts a Streamable HTTP MCP endpoint at `/mcp`. Your agent can request dashboard approval, check the decision, report status, log activity, and work with tasks on the Work board without installing a Gremlyte helper. The endpoint supports MCP `2025-06-18`, `2025-11-25`, and `2026-07-28`.

## Connect a client

The setup prompt from **Settings → Agents** does this for you. To do it by hand:

In **Settings → Agents**, open the agent and expand **Set up MCP by hand**. Copy the URL and the snippet for your client. Enable **Approvals**, **Agents**, **Activity**, or **Tasks** for the tools you need. The token appears only when you create or rotate it; otherwise replace `<your token>` with the saved token. Use HTTPS when connecting over a network. Keep the token and any configuration containing it out of shared files and source control.

Replace `https://your-gremlyte.example/mcp` with the URL shown in Settings. Keep the token out of command lines and shared files: put it in an environment variable named `GREMLYTE_TOKEN` (for example in your shell profile or a secrets manager) and reference it as shown.

**[Claude Code](https://code.claude.com/docs/en/mcp)** — run:

```sh
claude mcp add --scope user --transport http gremlyte https://your-gremlyte.example/mcp --header "Authorization: Bearer $GREMLYTE_TOKEN"
```

The shell expands `$GREMLYTE_TOKEN` when the command runs, so your shell history keeps only the variable name.

**[Cursor](https://cursor.com/docs/context/mcp)** — add this to your personal `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "gremlyte": {
      "url": "https://your-gremlyte.example/mcp",
      "headers": { "Authorization": "Bearer <your token>" }
    }
  }
}
```

**[Codex](https://developers.openai.com/codex/mcp)** — add this to `~/.codex/config.toml`:

```toml
[mcp_servers.gremlyte]
url = "https://your-gremlyte.example/mcp"
bearer_token_env_var = "GREMLYTE_TOKEN"
```

Set `GREMLYTE_TOKEN` in the environment that launches Codex.

## Tools

| Tool | Scope | What it does |
| --- | --- | --- |
| `request_approval` | `approvals` | Queues approval for a real-world action. Use `sideEffect: "external"` or `"irreversible"` as appropriate. Supply a new `externalId` for each new action, or omit it for a generated ID. `expiresInMinutes` (1 to 43200) is optional. |
| `check_approval` | `approvals` | Reads the current decision immediately. Poll at the suggested 15-second interval while waiting. Proceed only on `state: "approved"`; do not proceed on source-reported state, a timeout, a failure, or rejection. `expired` means nobody decided in time: don't proceed, and send a new request if it is still needed. |
| `report_status` | `agents` | Reports the current status and task. Without `externalId`, it updates the agent whose ID is the source’s ID, the same one the setup prompt uses. |
| `log_activity` | `activity` | Records an activity event. |
| `list_tasks` | `tasks` | Lists open work on the Work board, including the backlog. `mine: true` shows only tasks assigned to this agent. |
| `add_task` | `tasks` | Adds a task. Use `status: "backlog"` for an idea that isn't ready to start. |
| `update_task` | `tasks` | Moves, edits or assigns a task. Moving a backlog item to the board returns a new ID. Agents can't delete tasks. |

If the agent will perform the action itself after approval, leave the source’s decide webhook unset to avoid executing the same action twice. A configured webhook is called by the dashboard decide flow.

## Security

MCP accepts source bearer tokens, not dashboard session cookies. Access is scoped to the token’s tenant, source, and enabled payload kinds. It is write-only except for checking your source’s own approvals and, with **Tasks** enabled, reading and changing the whole Work board. An ingest token cannot make a human decision. Source-written terminal states are informational (`sourceState`); only the dashboard decide flow can record the decision that authorizes proceeding. Older approvals without that record are not treated as dashboard-approved.

If an `Origin` header is present, it must match the dashboard’s origin. The server also respects `DASH_ALLOWED_HOSTS` and limits each token to 60 requests per minute per process. For REST polling, see the [Ingest API](connectors.md#approval-check-back).
