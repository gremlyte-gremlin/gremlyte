import { hostname, userInfo } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { fetchJson, backoffMs, HttpError, text } from './support.mjs';
import * as claude from './adapters/claude.mjs';
import * as codex from './adapters/codex.mjs';
import * as copilot from './adapters/copilot.mjs';
import * as cursor from './adapters/cursor.mjs';

const adapters = { claude, codex, copilot, cursor };
const INTERVAL = 5 * 60_000;

function destination(raw) {
  try {
    const url = new URL(raw);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) return;
    url.pathname = url.pathname.replace(/\/$/, '') + '/api/ingest/limits';
    return url;
  } catch { return undefined; }
}

function failureText(error) {
  if (!(error instanceof HttpError)) return 'usage fetch failed';
  if (error.status === 401) return 'credential expired';
  return `HTTP ${error.status}`;
}

function configuration() {
  const flags = process.argv.slice(2);
  if (flags.includes('--help')) {
    console.log('Usage: node reporter/gremlyte-limits.mjs [--once]\nSet GREMLYTE_URL and GREMLYTE_TOKEN; optional GREMLYTE_ACCOUNT_LABEL and GREMLYTE_PROVIDERS.');
    return;
  }
  if (flags.some(f => f !== '--once')) throw new Error('configuration');
  const once = flags.includes('--once');
  const url = destination(process.env.GREMLYTE_URL);
  const token = text(process.env.GREMLYTE_TOKEN);
  if (!url || !token || !/^[\x21-\x7E]+$/.test(token)) throw new Error('configuration');
  const label = text(process.env.GREMLYTE_ACCOUNT_LABEL)?.slice(0, 100);
  const fallback = userInfo().username.slice(0, 100);
  const host = hostname().slice(0, 100);
  const names = text(process.env.GREMLYTE_PROVIDERS)?.split(',').map(s => s.trim()) ?? Object.keys(adapters);
  if (names.some(p => !Object.hasOwn(adapters, p))) throw new Error('configuration');

  return { once, url, token, label, fallback, host, providers: [...new Set(names)] };
}

async function run({ once, url, token, label, fallback, host, providers }) {
  const states = providers.map(provider => ({ provider, due: 0, failures: 0, checked: false, account: undefined }));
  const pending = new Map();
  let postAfter = 0;
  let postFailures = 0;
  const safe = (raw, max, cred) => {
    const value = text(raw);
    return value && ![token, cred?.token].some(secret => secret && value.includes(secret)) ? value.slice(0, max) : undefined;
  };

  do {
    await Promise.all(states.filter(s => s.due <= Date.now()).map(async s => {
      let cred;
      let report;
      const started = Date.now();
      try {
        cred = await adapters[s.provider].credentials();
        if (!cred) {
          if (!s.checked) console.log(`${s.provider}: no credentials (no usable local login or environment token)`);
          s.failures = 0;
          s.due = started + INTERVAL;
          return;
        }
        if (cred.expired) throw new HttpError(401);
        report = await adapters[s.provider].usage(cred);
        // Only a successful fetch can establish an identity when the user hasn't supplied one.
        s.account = safe(report.account, 100, cred) ?? safe(fallback, 100, cred);
        const windows = report.windows.flatMap(w => {
          const key = safe(w.key, 60, cred);
          const name = safe(w.label, 30, cred);
          if (!key || !name) return [];
          return [{ key, label: name, usedPct: w.usedPct, resetsAt: w.resetsAt, detail: w.detail,
            quantity: w.quantity && { used: w.quantity.used, total: w.quantity.total, unit: w.quantity.unit } }];
        });
        const account = safe(label, 100, cred) ?? s.account;
        if (account) pending.set(s.provider, { provider: s.provider, account, host, fetchedAt: new Date().toISOString(),
          plan: safe(report.plan, 60, cred), error: safe(report.error, 300, cred), windows });
        s.failures = 0;
        s.due = started + INTERVAL;
      } catch (error) {
        report = { error: failureText(error), plan: cred?.plan };
        const message = safe(report.error, 300, cred) ?? 'usage fetch failed';
        console.error(`${s.provider}: ${message}`);
        const account = safe(label ?? s.account, 100, cred);
        if (account) pending.set(s.provider, { provider: s.provider, account, host, fetchedAt: new Date().toISOString(),
          plan: safe(report.plan, 60, cred), error: message, windows: [] });
        s.due = Date.now() + backoffMs(++s.failures, error);
      } finally {
        s.checked = true;
      }
    }));

    if (pending.size && postAfter <= Date.now()) {
      try {
        const result = await fetchJson(url, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: [...pending.values()] }),
        });
        if (!Array.isArray(result?.rejected) || result.accepted + result.rejected.length !== pending.size) throw new Error('invalid ingest response');
        if (result.rejected.length) {
          console.error(`Gremlyte rejected ${result.rejected.length} report(s).`);
          if (once) process.exitCode = 1;
        }
        pending.clear();
        postFailures = 0;
        postAfter = 0;
      } catch (error) {
        const status = error instanceof HttpError ? error.status : undefined;
        const configError = status === 401 || status === 403;
        const hint = configError ? ' — check GREMLYTE_TOKEN and its limits scope.' : '';
        console.error(status ? `Gremlyte ingest: HTTP ${status}${hint}` : 'Gremlyte ingest failed.');
        if (once) process.exitCode = 1;
        if (status >= 400 && status < 500 && !configError && status !== 408 && status !== 429) {
          pending.clear();
          postFailures = 0;
          postAfter = 0;
        } else {
          postAfter = Date.now() + backoffMs(++postFailures, error);
        }
      }
    }
    if (!once) {
      const due = Math.min(...states.map(s => s.due), pending.size ? postAfter : Infinity);
      await sleep(Math.max(100, due - Date.now()));
    }
  } while (!once);
}

let config;
try {
  config = configuration();
} catch {
  console.error('Reporter could not start. Check GREMLYTE_URL (HTTPS or loopback HTTP), GREMLYTE_TOKEN, GREMLYTE_PROVIDERS and --once.');
  process.exitCode = 1;
}
if (config) run(config).catch(() => {
  console.error('Reporter: reporting loop failed.');
  process.exitCode = 1;
});
