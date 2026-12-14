# Gremlyte: rules for agents (Claude Code, Pi, Codex, humans)

**Stack:** Next.js 16 App Router, TypeScript, Tailwind v4, ioredis, node:sqlite. License: AGPL-3.0.

Read `docs/connectors.md` before you touch `lib/connectors` or any `/api` route.

## Commands

- `npm run dev`
- `npm run lint`, which runs eslint and `scripts/check-tui.mjs`
- `npm test`
- `npm run build`
- `/dev/tui` previews the TUI primitives in development and returns 404 in production.

Run lint, test and build before you call anything done.

## Design system

`npm run check:tui`, part of lint, enforces these rules.

- **Primitives:** build UI ONLY from the primitives in `components/tui.tsx` (Panel, PageHeader, DataTable, Btn, StatusGlyph, AgentTag, FilterTabs, BlockBar, Spinner, and so on). If you need something new, add a primitive there. Never restyle something ad hoc inside a page.
- **Forbidden:** the check fails on these.
  - `rounded-*` and `shadow-*`
  - `text-white` and raw palette colors such as `red-500`
  - `animate-pulse`
  - lucide-react and recharts
  - `var(--color-id-*)` anywhere outside tui.tsx

  Use theme tokens instead: `text-ink`, `text-good`, `border-border`, and so on.
- **Colors from data:** data gives a color as an index from 1 to 6, which maps to `var(--color-team-N)`. Never put a color string, class name or style that came from API data into the DOM.
- **Accessibility:** always pair a color with a glyph or text. Mark decorative glyphs `aria-hidden`.
- **Consistency:** a change to shared UI must reach every page. Check every route at 1440px and 390px.
- **Libraries:** don't add a UI library or a chart library.

## One of each (do not add a second)

- **Status vocabulary:** `normalizeStatus` in `lib/status.ts`. Components never compare raw status strings.
- **Polling:**
  - `lib/use-poll.ts` for general polling.
  - `lib/use-roster.ts` for the shared roster.
  - `lib/use-approvals-count.ts` for approvals.

  Don't write a new setInterval+fetch in a component.
- **Time formatting:** one helper.
- **Agent model:** `RosterAgent` in `lib/connectors/types.ts`.
  - `/api/roster` is the only roster endpoint.
  - The legacy routes are thin wrappers that keep their old response shape. Don't add logic to them.
  - Agent ids have the form `${source}:${externalId}`. History keys of legacy sources stay exactly as they are.

## Connectors (`lib/connectors`)

- **Kinds:** openclaw, paperclip, redis-alerts and ingest. The registry is static, with no plugin loader and no dynamic import.
- **No IO imports:** `types.ts` and `builtin/*` must not import next, lib/db or lib/redis. All IO goes through `ConnectorCtx`.
- **Config and secrets:**
  - Config comes from `gremlyte.config.yaml` (path in `GREMLYTE_CONFIG`). If that file is missing, it is synthesized from env.
  - Secrets are written as `${ENV}` references.
  - No IP addresses or hostnames in code.
  - Never disable TLS globally. Use `NODE_EXTRA_CA_CERTS` instead.
- **Credentialed fetches:** use `ctx.fetch` (which sets redirect:'error' and a timeout), and only against the configured baseUrl.
- **Ingest:**
  - The source always comes from the token, never from the request body.
  - Validate and cap every field.
  - Upsert by (tenant, source, externalId).
  - Payloads never carry callback URLs. Decide URLs come from config only.
- **Approvals:** every decision goes through `Hub.decide`, which runs these steps in order:
  1. Server-side confirm gate.
  2. Atomic claim (pending → deciding).
  3. One upstream call.
  4. Result: approved, rejected or failed. A timeout stays in deciding.
  5. Write to the activity log.

  Only a dashboard session may decide. Approving anything with an external side effect (for example a social media post) needs an explicit confirm, and never gets a single-key shortcut.
- **Never fail open:** an unset token or secret means 401 or 503, never allow.

## Security

Auth lives in `proxy.ts` and `lib/auth.ts`, and it fails closed. Connector tokens only open ingest POST routes, the scoped approval check-back GET, and `/mcp`. The legacy ingest token also has the explicit compatibility routes in `lib/auth.ts`.

For new routes:
- Protect them with a session by default.
- Validate input.
- Return generic errors and log the details server-side.

## Naming

The product is **Gremlyte**, and its mascot is **the Gremlet**. Don't bring back "Mission Control" in the UI, the docs or new identifiers. Legacy database filenames are retained only for compatibility. See the [OpenClaw status plugin](plugins/gremlyte-agent-status/README.md) for its current ID and upgrade instructions.
