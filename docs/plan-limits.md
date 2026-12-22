# Plan limits

Overview shows how much of each Claude, ChatGPT/Codex, GitHub Copilot or Cursor subscription you've used and when each reported window resets. The percentages are account-wide and come from each provider's usage endpoint, not from Gremlyte's agent activity. Gremlyte doesn't show token counts or dollar costs. A window hitting 90% or 100% can create an activity entry. A good report below 90% re-arms both thresholds; briefly missing a window doesn't. A batch can create up to 20 entries.

## Set up a reporter

1. As an admin, open **Settings → Agents → add agent → Advanced → Custom key**, and select **Limits** only (uncheck **Agents** and **Activity**). Copy the issued token; it isn't shown again. Alternatively, give the server a random `LIMITS_TOKEN` and add this to `connectors` in your YAML:

   ```yaml
    - { id: limits-pc, kind: ingest, token: "${LIMITS_TOKEN}", accepts: [limits] }
   ```

2. Copy the entire `reporter/` folder to a machine where you're signed in to the provider, and run it as the same OS user. Use Node.js 22.13 or later. Set these in the reporter process's environment:

   | Variable | Meaning |
   |---|---|
   | `GREMLYTE_URL` | Dashboard base URL. Use HTTPS except for local loopback HTTP. |
   | `GREMLYTE_TOKEN` | The Limits-only ingest token from step 1, **not** a provider token. |
   | `GREMLYTE_ACCOUNT_LABEL` | Optional stable label. After a successful fetch the reporter uses the name/email returned by the endpoint, or the local username. Without an explicit label, it won't send errors before the first success. Use the same explicit label on machines reporting the same account and distinct labels for distinct accounts of one provider. |
   | `GREMLYTE_PROVIDERS` | Optional comma-separated subset of `claude,codex,copilot,cursor`. Defaults to all four; providers without credentials are skipped. |

   A connector without explicit `accepts` and the legacy `DASH_INGEST_TOKEN` cannot ingest limits.

3. Run `node reporter/gremlyte-limits.mjs` for a five-minute polling loop, or `node reporter/gremlyte-limits.mjs --once` for a single pass. Prefer the loop if you need backoff across polls. With `--once`, the scheduler controls the cadence and each run starts with no previous backoff or discovered account label.

## Schedule it

- **Linux (cron):** Put the environment variables in a user-owned, shell-readable file (`chmod 600 ~/.config/gremlyte-reporter.env`). Use absolute paths; add this to the logged-in CLI user's crontab:

  ```cron
  */5 * * * * set -a; . "$HOME/.config/gremlyte-reporter.env" && /usr/bin/node /home/me/gremlyte/reporter/gremlyte-limits.mjs --once
  ```

- **macOS (launchd):** Create a LaunchAgent plist in `~/Library/LaunchAgents/dev.gremlyte.limits.plist` (user-only permissions). Set `Label` to `dev.gremlyte.limits`, `ProgramArguments` to the absolute Node and script paths, `EnvironmentVariables` to the variables above, and `RunAtLoad` and `KeepAlive` to true. Load with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.gremlyte.limits.plist`. Run it as your logged-in user so it can access your unlocked Keychain if needed.
- **Windows (Task Scheduler):** Set the environment variables for the CLI user, then run this PowerShell one-liner with paths adjusted. The task runs as that user at logon; sign out and back in to pick up updated environment variables.

  ```powershell
  Register-ScheduledTask -TaskName GremlyteLimits -Action (New-ScheduledTaskAction -Execute 'C:\Program Files\nodejs\node.exe' -Argument '"C:\tools\gremlyte\reporter\gremlyte-limits.mjs"') -Trigger (New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name))
  ```

Don't put tokens in command-line arguments, repository files or shared logs.

## Credentials and stale results

- **Claude:** `CLAUDE_CODE_OAUTH_TOKEN`, Claude Code's credential file, macOS Keychain, then Pi's Anthropic OAuth login.
- **Codex:** Codex CLI's `auth.json`, then Pi's `openai-codex` OAuth login.
- **Copilot:** `COPILOT_GITHUB_TOKEN`, a local Copilot `apps.json` (including the Windows config location), then Pi's GitHub.com Copilot login. Only GitHub-shaped tokens go to the pinned GitHub.com endpoint. Pi logins configured for a GitHub Enterprise host aren't sent there.
- **Cursor:** `CURSOR_API_KEY`, cursor-agent's macOS Keychain login, then the Cursor app's local database opened read-only. Cursor's API-key exchange yields a temporary access token kept in memory only.

The reporter reads credentials; it never edits them or refreshes OAuth. Each credential goes only to its own provider and never through redirects. Only usage data, account/host labels and safe error messages go to Gremlyte, authenticated by the separate ingest token. If a credential expires, let its CLI renew it or sign in again.

These endpoints are undocumented and can change. A report is stale after 15 minutes without an update or if an error is recorded. Errors don't replace a fresh good report from another host, and any error that is recorded retains the last good windows and their timestamp. If a reset time isn't available, it isn't shown. In the polling loop failures back off from two minutes up to an hour; rate limits wait at least ten minutes, respecting `Retry-After` up to an hour. A rejected ingest batch is dropped on permanent client errors; authentication and scope errors are logged with a configuration hint and retried with backoff in loop mode.
