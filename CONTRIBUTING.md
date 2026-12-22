# Contributing to Gremlyte

Use Node.js 22.13 or newer and a local Redis instance. Run `npm ci`, copy `.env.example` to `.env.local`, configure Redis, and run `npm run dev`. Use the setup code from the server log to create the first admin at `/setup`.

Before opening a pull request, run:

```sh
npm run lint
npx tsc --noEmit
npm test
npm run build
```

Keep pull requests small and focused. Explain what changed and how you verified it, and add regression tests when behavior changes. Build UI with the shared TUI primitives in `components/tui.tsx`; see [AGENTS.md](AGENTS.md) for the design rules and the dev-only `/dev/tui` preview.

By submitting a contribution, you agree to license it under [AGPL-3.0-only](LICENSE). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

Stack: Next.js 16 (App Router), TypeScript, Tailwind v4, `ioredis`, Node's built-in `node:sqlite`. `/api/version` reports the version and, when built with `--build-arg BUILD_TIME=...`, the build time.
