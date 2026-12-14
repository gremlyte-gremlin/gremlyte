import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseUsage as claude } from '../reporter/adapters/claude.mjs';
import { parseUsage as codex } from '../reporter/adapters/codex.mjs';
import { isGitHubToken, parseUsage as copilot, usage as fetchCopilot } from '../reporter/adapters/copilot.mjs';
import { parseUsage as cursor } from '../reporter/adapters/cursor.mjs';
import { backoffMs, firstCredential, HttpError } from '../reporter/support.mjs';
import { validateLimits } from '../lib/connectors/ingest.ts';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/limits/${name}.json`, import.meta.url), 'utf8'));
function check(provider, result) {
  const { account, ...data } = result;
  const fetchedAt = '2026-12-13T00:00:00Z';
  const valid = validateLimits({ provider, account: account ?? 'fixture', fetchedAt, ...data }, Date.parse(fetchedAt));
  assert.ok(valid.ok, valid.error);
  return result;
}

test('Claude parses precise 5h and 7d percentages and reset offsets', () => {
  const source = fixture('claude-oauth-usage');
  const { windows } = check('claude', claude(source));
  assert.deepEqual(windows.map(w => [w.key, w.usedPct, w.resetsAt]), [
    ['five_hour', 10.3, '2026-12-05T12:30:00.272Z'], ['seven_day', 74.7, '2026-12-06T13:00:00.272Z'],
  ]);
  assert.equal(claude({ ...source, seven_day_sonnet: source.seven_day }).windows[2].detail, true);
});

test('Codex parses windows and stable model details', () => {
  const { windows, plan } = check('codex', codex(fixture('codex-wham-usage')));
  assert.equal(plan, 'Pro');
  assert.deepEqual(windows.map(w => [w.label, w.usedPct, w.detail]), [['5h', 22, undefined], ['7d', 61, undefined], ['5h Spark', 5, true]]);
  assert.equal(windows[0].resetsAt, new Date(1796473800 * 1000).toISOString());
  assert.equal(new Set(windows.map(w => w.key)).size, 3);
});

test('Copilot parses current paid credits, legacy percentages, and free quotas', () => {
  const paid = check('copilot', copilot(fixture('copilot-user-paid')));
  assert.equal(paid.plan, 'Enterprise');
  assert.deepEqual(paid.windows[0].quantity, { used: 2084, total: 8000, unit: 'credits' });
  assert.equal(paid.windows[0].usedPct, 26.05);
  const legacy = check('copilot', copilot(fixture('copilot-user')));
  assert.equal(legacy.account, 'octocat');
  assert.ok(Math.abs(legacy.windows[0].usedPct - 42.7) < 0.001);
  const free = check('copilot', copilot(fixture('copilot-user-free')));
  assert.equal(free.plan, 'Free');
  assert.deepEqual(free.windows.map(w => [w.key, w.usedPct]), [['chat', 0], ['completions', 0]]);
  assert.equal(free.windows[0].resetsAt, '2027-01-01T00:00:00.000Z');
});

test('Cursor shows included usage and details with no spend amounts', () => {
  const { windows, plan } = check('cursor', cursor(fixture('cursor-current-period-usage'), fixture('cursor-plan-info')));
  assert.equal(plan, 'Plus');
  assert.deepEqual(windows.map(w => [w.label, w.usedPct, w.detail]), [['wk', 0.7692307692307693, undefined], ['wk auto', 0.7692307692307693, true]]);
  assert.equal(windows[0].resetsAt, new Date(1797054447610).toISOString());
  assert.ok(windows.every(w => !w.quantity));
  const onlyAuto = cursor({ ...fixture('cursor-current-period-usage'), planUsage: { autoPercentUsed: 12 } });
  assert.deepEqual(onlyAuto.windows.map(w => [w.key, w.usedPct]), [['included_auto', 12]]);
  assert.deepEqual(cursor({ enabled: false }).windows, []);
});

test('Copilot never transmits non-GitHub tokens or follows redirects', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://example.test'));
  await assert.rejects(fetchCopilot({ token: 'not-a-github-token' }));
  assert.equal(fetch.mock.callCount(), 0);
  for (const prefix of ['gho_', 'ghu_', 'ghp_', 'github_pat_']) assert.equal(isGitHubToken(prefix + 'fixture'), true);
  await assert.rejects(fetchCopilot({ token: 'gho_fixture' }), { status: 302 });
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.github.com/copilot_internal/user');
  assert.equal(init.redirect, 'error');
});

test('credential selection skips expired candidates and backoff honors 429', async () => {
  const expired = () => ({ token: 'old', expiresAt: 1 });
  assert.deepEqual(await firstCredential([expired], 2), { expired: true, plan: undefined });
  assert.deepEqual(await firstCredential([expired, () => ({ token: 'valid' })], 2), { token: 'valid' });
  assert.equal(backoffMs(1), 120_000);
  assert.equal(backoffMs(2), 240_000);
  assert.equal(backoffMs(20), 3_600_000);
  assert.equal(backoffMs(1, new HttpError(429)), 600_000);
  assert.equal(backoffMs(1, new HttpError(429, '900')), 900_000);
});

test('reporter --once reads the Pi Codex fallback without refreshing or forwarding it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gremlyte-reporter-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, 'fetch.mjs');
  const ingest = 'http://127.0.0.1:4317/api/ingest/limits';
  const provider = 'https://chatgpt.com/backend-api/wham/usage';
  const access = 'fixture-codex-access';
  const ingestToken = 'fixture-dashboard-token';
  writeFileSync(preload, `
    globalThis.fetch = async (url, init) => {
      const dest = String(url);
      if (init.redirect !== 'error') throw new Error('redirect allowed');
      if (dest === ${JSON.stringify(provider)} && init.headers.Authorization === 'Bearer ${access}' &&
          init.headers['ChatGPT-Account-Id'] === 'acct_fixture') {
        if (process.env.FIXTURE_EXPIRED === 'true') throw new Error('sent expired bearer');
        return Response.json(${JSON.stringify(fixture('codex-wham-usage'))});
      }
      if (dest !== ${JSON.stringify(ingest)} || init.headers.Authorization !== 'Bearer ${ingestToken}') throw new Error('unexpected destination or authorization');
      process.stdout.write(init.body);
      return Response.json({ accepted: 1, rejected: [] });
    };
  `);
  const env = { ...process.env, CODEX_HOME: join(dir, 'not-logged-in'), PI_CODING_AGENT_DIR: dir,
    GREMLYTE_URL: 'http://127.0.0.1:4317', GREMLYTE_TOKEN: ingestToken, GREMLYTE_PROVIDERS: 'codex', GREMLYTE_ACCOUNT_LABEL: 'test' };
  const reporter = fileURLToPath(new URL('../reporter/gremlyte-limits.mjs', import.meta.url));
  const auth = join(dir, 'auth.json');
  for (const [expired, label] of [[false, 'test'], [true, 'test'], [true, '']]) {
    const contents = JSON.stringify({ 'openai-codex': { type: 'oauth', access, accountId: 'acct_fixture',
      expires: Date.now() + (expired ? -120_000 : 120_000), refresh: 'fixture-do-not-refresh' } });
    writeFileSync(auth, contents);
    const stdout = execFileSync(process.execPath, ['--import', pathToFileURL(preload).href, reporter, '--once'], {
      env: { ...env, GREMLYTE_ACCOUNT_LABEL: label, FIXTURE_EXPIRED: String(expired) }, encoding: 'utf8', timeout: 10_000,
    });
    assert.ok(!stdout.includes(access) && !stdout.includes('fixture-do-not-refresh') && !stdout.includes(ingestToken));
    assert.equal(readFileSync(auth, 'utf8'), contents);
    if (!label) {
      assert.equal(stdout, '', 'an unknown account does not get an error-only report');
      continue;
    }
    const [item] = JSON.parse(stdout).items;
    assert.equal(item.account, 'test');
    assert.equal(item.provider, 'codex');
    assert.equal(item.error, expired ? 'credential expired' : undefined);
    assert.equal(item.windows.length, expired ? 0 : 3);
    assert.equal(validateLimits(item).ok, true);
  }
});

test('reporter loop drops permanent rejections, backs off retryable failures, and remembers account identity', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gremlyte-loop-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, 'loop.mjs');
  writeFileSync(preload, `
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    const timers = createRequire(import.meta.url)('node:timers/promises');
    const scenario = process.env.FIXTURE_SCENARIO;
    let clock = 0;
    let posts = 0;
    let reads = 0;
    Date.now = () => clock;
    timers.setTimeout = async ms => {
      if (posts >= 2 || clock + ms > 20 * 60_000) process.exit(0);
      clock += ms;
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://api.anthropic.com/api/oauth/usage') {
        ++reads;
        if (scenario === 'identity' && reads !== 2) return new Response('untrusted response', { status: 401 });
        return Response.json({ email: 'known@example.test', five_hour: { utilization: 25 } });
      }
      if (String(url) !== 'http://127.0.0.1:4317/api/ingest/limits') throw new Error('unexpected destination');
      ++posts;
      const [item] = JSON.parse(init.body).items;
      console.log(JSON.stringify([clock / 60_000, item.account, item.error ?? null]));
      const status = Number(scenario);
      if (posts === 1 && status) return new Response('untrusted response', { status });
      if (posts === 1 && scenario === 'network') throw new Error('untrusted network error');
      return Response.json({ accepted: 1, rejected: [] });
    };
  `);
  const reporter = fileURLToPath(new URL('../reporter/gremlyte-limits.mjs', import.meta.url));
  for (const [scenario, expected] of [
    ['400', [[0, null], [5, null]]],
    ['403', [[0, null], [2, null]]],
    ['408', [[0, null], [2, null]]],
    ['429', [[0, null], [10, null]]],
    ['503', [[0, null], [2, null]]],
    ['network', [[0, null], [2, null]]],
    ['identity', [[2, null], [7, 'credential expired']]],
  ]) {
    const stdout = execFileSync(process.execPath, ['--import', pathToFileURL(preload).href, reporter], {
      env: { ...process.env, GREMLYTE_URL: 'http://127.0.0.1:4317', GREMLYTE_TOKEN: 'fixture-dashboard-token',
        GREMLYTE_PROVIDERS: 'claude', GREMLYTE_ACCOUNT_LABEL: '', CLAUDE_CODE_OAUTH_TOKEN: 'fixture-claude-token', FIXTURE_SCENARIO: scenario },
      encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.deepEqual(stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)),
      expected.map(([minute, error]) => [minute, 'known@example.test', error]), scenario);
  }
});
