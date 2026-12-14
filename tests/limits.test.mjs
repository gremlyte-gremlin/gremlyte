import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { decide } from '../lib/auth.ts';
import { parseConfig } from '../lib/connectors/config.ts';
import { resolveIngestToken, validateLimits } from '../lib/connectors/ingest.ts';
import { initIngestSchema, listApprovalItems, listIngestAgents, listLimits, MAX_LIMIT_ALERTS_PER_REQUEST, upsertLimits } from '../lib/ingest-store.ts';

const base = Date.parse('2026-12-13T12:00:00Z');
const at = min => new Date(base + min * 60_000).toISOString();
const report = (min, usedPct, extra = {}) => ({
  provider: 'claude', account: 'work', plan: 'Pro', fetchedAt: at(min),
  windows: [{ key: 'five_hour', label: '5h', usedPct, resetsAt: at(60) }], ...extra,
});

test('validateLimits accepts ISO offsets, clamps, and drops unknown fields at every level', () => {
  const input = report(0, 120, { fetchedAt: '2026-12-13T13:00:00+01:00', token: 'not stored' });
  Object.assign(input.windows[0], { detail: true, credential: 'not stored', quantity: { used: 2, total: 1, unit: 'credits', secret: 'not stored' } });
  const result = validateLimits(input, base);
  assert.ok(result.ok);
  assert.equal(result.value.fetchedAt, at(0));
  assert.equal(result.value.windows[0].usedPct, 100);
  assert.deepEqual(result.value.windows[0].quantity, { used: 2, total: 1, unit: 'credits' });
  assert.ok(!JSON.stringify(result.value).includes('not stored'));
  assert.equal(validateLimits(report(0, -1), base).value.windows[0].usedPct, 0);
});

test('validateLimits rejects invalid fields, windows and non-ISO timestamps', () => {
  const w = report(0, 3).windows[0];
  for (const extra of [
    { provider: 'Claude' }, { account: 'x'.repeat(101) }, { plan: 1 }, { host: null },
    { fetchedAt: 'December 13, 2026' }, { fetchedAt: undefined }, { fetchedAt: '2026-02-30T00:00:00Z' },
    { fetchedAt: '2026-99-99T00:00:00Z' }, { fetchedAt: '2026-12-13T24:00:00Z' },
    { windows: Array(13).fill(w) }, { windows: [w, w] }, { windows: [{ ...w, key: '../x' }] },
    { windows: [{ ...w, usedPct: '42' }] }, { windows: [{ ...w, usedPct: Infinity }] },
    { windows: [{ ...w, resetsAt: '12/13/2026' }] }, { windows: [{ ...w, detail: 1 }] },
    { windows: [{ ...w, quantity: { used: 1, total: '2', unit: 'credits' } }] },
  ]) assert.equal(validateLimits(report(0, 1, extra), base).ok, false, JSON.stringify(extra));
});

test('validateLimits bounds fetchedAt, not resetsAt', () => {
  for (const [min, expected] of [[-1441, false], [-1440, true], [5, true], [6, false]]) {
    const input = report(min, 30);
    input.windows[0].resetsAt = at(10_080);
    assert.equal(validateLimits(input, base).ok, expected, `${min} minute offset`);
  }
});

function store(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initIngestSchema(db);
  const alerts = [];
  return {
    alerts,
    put: (item, source = 'desktop', tenant = 'demo', budget) =>
      upsertLimits(db, tenant, source, item, e => alerts.push(e), Date.parse(item.fetchedAt), budget),
    read: (min = 0, tenant = 'demo') => listLimits(db, tenant, Date.parse(at(min))),
  };
}

test('one row per provider/account/tenant; newer wins across sources', t => {
  const s = store(t);
  s.put(report(2, 12), 'desktop');
  s.put(report(1, 100), 'laptop');
  s.put(report(2, 100), 'laptop');
  assert.deepEqual(s.read(2).map(a => [a.windows[0].usedPct, a.source]), [[12, 'desktop']]);
  assert.equal(s.alerts.length, 0);
  s.put(report(3, 40), 'laptop');
  s.put(report(3, 50), 'desktop', 'other');
  assert.deepEqual(s.read(3).map(a => [a.windows[0].usedPct, a.source]), [[40, 'laptop']]);
  assert.equal(s.read(3, 'other')[0].windows[0].usedPct, 50);
  assert.equal(s.read(18)[0].stale, false);
  assert.equal(s.read(19)[0].stale, true);
});

test('an error cannot override a fresh good row from another host', t => {
  const s = store(t);
  s.put(report(1, 42));
  const good = s.read(1)[0];
  assert.equal(s.put(report(16, 100, { error: 'HTTP 429', host: 'other' }), 'laptop'), 0);
  assert.deepEqual(s.read(16)[0], good);
  assert.equal(s.alerts.length, 0);
});

test('errors on stale or new accounts never write windows or re-arm alerts', t => {
  const s = store(t);
  s.put(report(1, 95));
  s.put(report(17, 0, { error: 'HTTP 429', plan: undefined }), 'laptop');
  assert.deepEqual(s.read(17)[0], { ...report(17, 95), error: 'HTTP 429', host: undefined, source: 'laptop', lastGoodAt: at(1), stale: true });
  s.put(report(18, 95));
  assert.equal(s.read(18)[0].error, undefined);
  assert.equal(s.read(18)[0].stale, false);
  assert.equal(s.alerts.length, 1);
  s.put(report(19, 100, { account: 'new', error: 'credential expired' }));
  const row = s.read(19).find(a => a.account === 'new');
  assert.deepEqual(row.windows, []);
  assert.equal(row.lastGoodAt, undefined);
  assert.equal(s.alerts.length, 1);
});

test('alerts follow 90/100 crossings, ignore error-only posts and re-arm at reset', t => {
  const s = store(t);
  for (const [minute, used] of [80, 90, 93, 100, 100, 5, 100].entries()) s.put(report(minute, used));
  s.put(report(7, 0, { error: 'HTTP 429', windows: [] }));
  s.put(report(8, 100));
  assert.deepEqual(s.alerts.map(e => e.status), ['warning', 'error', 'warning', 'error']);
  assert.deepEqual(s.alerts[0], {
    agent: 'limits', action: 'plan limit', status: 'warning', source: 'desktop', tenant_id: 'demo',
    detail: 'claude (work) 5h at 90% · resets in 59 minutes',
  });
});

test('threshold history survives missing windows and only re-arms below 90', t => {
  const s = store(t);
  s.put(report(0, 95));
  s.put(report(1, 98));
  s.put(report(2, 0, { windows: [] }));
  s.put(report(3, 95));
  assert.deepEqual(s.alerts.map(e => e.status), ['warning']);
  for (const [min, used] of [[4, 100], [5, 94], [6, 100]]) s.put(report(min, used));
  assert.deepEqual(s.alerts.map(e => e.status), ['warning', 'error']);
  s.put(report(7, 10));
  s.put(report(8, 92));
  assert.deepEqual(s.alerts.map(e => e.status), ['warning', 'error', 'warning']);
});

test('a request writes at most 20 alerts across items without queuing suppressed crossings', t => {
  const s = store(t);
  const entries = account => ({ account, windows: Array.from({ length: 12 }, (_, i) => ({ key: `w_${i}`, label: 'weekly', usedPct: 100 })) });
  let budget = MAX_LIMIT_ALERTS_PER_REQUEST;
  for (const account of ['a', 'b']) budget -= s.put(report(0, 100, entries(account)), 'desktop', 'demo', budget);
  assert.equal(budget, 0);
  assert.equal(s.alerts.length, 20);
  assert.deepEqual(s.alerts.slice(0, 2).map(e => e.status), ['warning', 'error']);
  assert.equal(s.put(report(1, 100, entries('a'))), 0);
  assert.equal(s.put(report(1, 100, entries('b'))), 0);
  assert.equal(s.read(1).length, 2);
});

test('initIngestSchema upgrades an existing plan_limits table without touching other ingest rows', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initIngestSchema(db);
  db.exec(`
    ALTER TABLE plan_limits DROP COLUMN alerted;
    INSERT INTO approvals (source, external_id, title, created_at, updated_at)
      VALUES ('older', 'approval', 'Existing approval', '${at(0)}', '${at(0)}');
    INSERT INTO ingest_agents (source, external_id, name, status, last_signal, updated_at)
      VALUES ('older', 'agent', 'Existing agent', 'idle', '${at(0)}', '${at(0)}');
  `);
  db.prepare(`INSERT INTO plan_limits (tenant_id, provider, account, source, windows, fetched_at, last_good_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('self', 'claude', 'work', 'older', JSON.stringify(report(0, 100).windows), at(0), at(0), at(0));
  initIngestSchema(db);
  initIngestSchema(db);
  assert.equal(listApprovalItems(db, 'self', 'older')[0].title, 'Existing approval');
  assert.equal(listIngestAgents(db, 'self', 'older')[0].name, 'Existing agent');
  assert.equal(listLimits(db, 'self')[0].windows[0].usedPct, 100);
  assert.deepEqual(JSON.parse(db.prepare('SELECT alerted FROM plan_limits').get().alerted), { five_hour: { 90: at(0), 100: at(0) } });
  assert.equal(upsertLimits(db, 'self', 'desktop', report(1, 100), () => assert.fail('duplicate alert on upgrade'), Date.parse(at(1))), 0);
});

test('write scope differs from session read access', () => {
  const config = parseConfig(`tenant: demo
connectors:
  - { id: agent, kind: ingest, token: agent-test, accepts: [agents] }
  - { id: usage, kind: ingest, token: usage-test, accepts: [limits] }`, {});
  const scope = token => resolveIngestToken(token, config, {});
  assert.equal(scope('agent-test').accepts.includes('limits'), false);
  assert.deepEqual(scope('usage-test'), { tenantId: 'demo', connectorId: 'usage', accepts: ['limits'] });
  assert.deepEqual(resolveIngestToken('usage-test', config, { DASH_INGEST_TOKEN: 'usage-test' }).accepts, [], 'a reused legacy secret cannot write limits');
  const request = { host: 'localhost', origin: null, setupMode: false, session: null, authorization: 'Bearer usage-test' };
  const auth = { isConnectorToken: token => !!scope(token) };
  assert.equal(decide({ ...request, method: 'POST', pathname: '/api/ingest/limits' }, auth), 'allow');
  assert.equal(decide({ ...request, method: 'GET', pathname: '/api/limits' }, auth), 'unauthorized');
  assert.equal(decide({ ...request, method: 'GET', pathname: '/api/limits', session: { role: 'viewer', userId: 'u' } }, auth), 'allow');
});
