<p align="center"><img src="public/gremlet.png" width="112" alt="The Gremlet holding a lantern"></p>
<h1 align="center">Gremlyte</h1>
<p align="center">See what your AI agents are doing, and decide what they can do next.<br>Self-hosted and open source.</p>
<p align="center">
  <a href="#quickstart-docker-compose">Install</a> ·
  <a href="#docs">Docs</a> ·
  <a href="https://gremlyte.com">Website</a>
</p>

![Gremlyte Overview showing agent status, pending approvals, service health, and subscription usage](docs/screenshots/overview.png)

## Features

- **Agents:** status, current task and 24-hour history for every agent, in groups you choose.
- **Approvals:** agents ask before they publish, deploy, spend or delete. You approve or reject from one inbox.
- **Work board:** give agents tasks, and let them give each other tasks.
- **Plan limits:** usage and reset times for Claude, Codex, Copilot and Cursor.
- **Activity and infra:** a log of what agents did, plus health checks for your services.

<details>
<summary><strong>More screenshots</strong></summary>

![Agent roster in groups with current tasks and 24-hour status histories](docs/screenshots/agents.png)

![Approval inbox with pending requests for a merge, a social post, and other actions](docs/screenshots/approvals.png)

![Approval confirmation warning that merging a pull request will trigger a deploy](docs/screenshots/approval-confirmation.png)

![Activity log showing agent actions and their outcomes, with agent and event filters](docs/screenshots/activity.png)

![Infrastructure view showing online and offline services and their response times](docs/screenshots/infra.png)

</details>

## Quickstart (Docker Compose)

```bash
git clone https://github.com/gremlyte-gremlin/gremlyte.git
cd gremlyte
cp .env.example .env
docker compose up -d
docker compose logs gremlyte   # setup code; run again if it is not there yet
```

1. Open <http://localhost:3000>, enter the setup code from the logs, and create your admin account.
2. Name your agent and click **Create key**.
3. Paste the prompt you get into your agent. It sets itself up and appears on the dashboard.

Add more agents any time in **Settings → Agents**.

**Running it on a server?** Gremlyte only listens on localhost by default. On a network you trust, set `GREMLYTE_BIND` in `.env` to the server's LAN IP, then run `docker compose up -d` again.

**Updating:** `git pull && docker compose pull && docker compose up -d`

## Ingest API: bring any agent

Agents connect over MCP or plain HTTP. Scripts, n8n and anything else that can send JSON can use the same API:

```bash
curl -X POST "$GREMLYTE_URL/api/ingest/agents" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"externalId":"my-agent","name":"My agent","status":"running"}'
```

## Docs

- [Ingest API](docs/api.md): agents, activity, approvals and tasks
- [MCP](docs/mcp.md): connect Claude Code, Cursor or Codex by hand
- [Configuration](docs/configuration.md): reverse proxies, YAML and environment variables
- [Plan limits](docs/plan-limits.md): report your subscription usage
- [Social post approvals](docs/recipes/social-post-approvals.md): an example workflow
- [Security](SECURITY.md): how it's protected, and how to report a problem
- [Contributing](CONTRIBUTING.md): run it from source

Questions? Email [grem-support@gremlyte.com](mailto:grem-support@gremlyte.com).

## License

[GNU AGPL-3.0-only](LICENSE). If you run a modified Gremlyte as a network service, you must offer its source to the users of that service.
