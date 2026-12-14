import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { parseConfig, synthesizeConfig, withLegacyConnector } from '../lib/connectors/config.ts';
import { resolveIngestToken, validateAgent, validateActivity, validateApproval, parseBatch, gateDecision, mergeState, stricter } from '../lib/connectors/ingest.ts';
import { initIngestSchema, upsertApproval, claimApproval, finishApproval, listApprovalItems, upsertIngestAgent, listIngestAgents } from '../lib/ingest-store.ts';
import { decide as authDecide } from '../lib/auth.ts';

const YAML = `
connectors:
  - { id: cc, kind: ingest, token: tok-cc, accepts: [agents, activity] }
  - { id: social, kind: ingest, token: tok-social, accepts: [approvals], approvals: { defaultSideEffect: external } }
  - { id: default, kind: ingest, token: tok-default }
`;
const cfg = () => parseConfig(YAML, {});

test('resolveIngestToken: unknown, empty, scoped, legacy', () => {
  const c = cfg();
  assert.equal(resolveIngestToken('nope', c, {}), null);
  assert.equal(resolveIngestToken('', c, {}), null);
  assert.equal(resolveIngestToken(undefined, c, { DASH_INGEST_TOKEN: '' }), null);
  assert.deepEqual(resolveIngestToken('tok-cc', c, {}), { tenantId: 'self', connectorId: 'cc', accepts: ['agents', 'activity'] });
  assert.deepEqual(resolveIngestToken('tok-social', c, {}).accepts, ['approvals']);
  const legacy = resolveIngestToken('legacy-secret', c, { DASH_INGEST_TOKEN: 'legacy-secret' });
  assert.equal(legacy.connectorId, 'legacy');
  assert.deepEqual(legacy.accepts, ['agents', 'activity', 'approvals']);
  assert.deepEqual(resolveIngestToken('tok-default', c, {}).accepts, ['agents', 'activity', 'approvals']);
  assert.equal(resolveIngestToken('legacy-secret', c, {}), null, 'legacy off when env unset');
});

test('config: duplicate ingest tokens and unset secrets are startup errors', () => {
  assert.throws(() => parseConfig('connectors:\n  - {id: a, kind: ingest, token: x}\n  - {id: b, kind: ingest, token: x}\n', {}), /already used/);
  assert.throws(() => parseConfig('connectors:\n  - {id: a, kind: ingest, token: "${NOPE}"}\n', {}), /connector "a".*NOPE/);
});

test('env synthesis has no guessed hosts', () => {
  const none = synthesizeConfig({});
  assert.deepEqual(none.connectors, []);
  assert.ok(none.notices.some(n => /OPENCLAW_BASE_URL/.test(n)));
});

test('validateAgent: caps, unknown fields dropped, bad href/color rejected', () => {
  const ok = validateAgent({ externalId: 'cc@pc', name: 'n'.repeat(300), status: 'running', tag: 'x'.repeat(40), source: 'evil', color: 2, href: '/agents' });
  assert.ok(ok.ok);
  assert.equal(ok.value.name.length, 100);
  assert.equal(ok.value.tag.length, 12);
  assert.equal('source' in ok.value, false);
  assert.ok(!validateAgent({ externalId: 'a', name: 'n', href: 'javascript:alert(1)' }).ok);
  assert.ok(!validateAgent({ externalId: 'a', name: 'n', href: '//evil.example' }).ok);
  assert.ok(!validateAgent({ externalId: 'a', name: 'n', color: 'red' }).ok);
  assert.ok(!validateAgent({ externalId: 'a', name: 'n', color: 7 }).ok);
  assert.ok(!validateAgent({ name: 'n' }).ok, 'externalId required');
  assert.ok(!validateAgent({ externalId: 'a b', name: 'n' }).ok);
  for (const id of ['..', 'a/b', 'a\\b', 'a..b', 'a\tb', 'a\nb', '../x']) assert.ok(!validateAgent({ externalId: id, name: 'n' }).ok, `externalId ${JSON.stringify(id)} rejected`);
  assert.ok(validateAgent({ externalId: 'cc@pc.v1', name: 'n' }).ok);
  assert.ok(!validateApproval({ externalId: '../x', title: 't' }).ok);
  assert.ok(!validateActivity({ externalId: 'a/b', agent: 'x' }).ok);
});

test('validateActivity: legacy aliases, detail required on failure', () => {
  const v = validateActivity({ agent: 'a', status: 'idle', resource_type: 't', before_value: 'x', consequential: 'true' });
  assert.ok(v.ok);
  assert.equal(v.value.status, 'completed');
  assert.equal(v.value.resource_type, 't');
  assert.equal(v.value.before, 'x');
  assert.equal(v.value.consequential, true);
  assert.ok(!validateActivity({ agent: 'a', status: 'failed' }).ok);
});

test('validateApproval: media must be http(s), caps, state', () => {
  assert.ok(!validateApproval({ externalId: 'a', title: 't', media: [{ url: 'javascript:1' }] }).ok);
  assert.ok(!validateApproval({ externalId: 'a', title: 't', media: [{ url: 'data:text/html,x' }] }).ok);
  assert.ok(!validateApproval({ externalId: 'a', title: 't', state: 'deciding' }).ok);
  const v = validateApproval({ externalId: 'a', title: 't'.repeat(500), fields: { k: 'v'.repeat(900) }, evil: 1 });
  assert.ok(v.ok);
  assert.equal(v.value.title.length, 200);
  assert.equal(v.value.fields.k.length, 500);
  assert.deepEqual(v.value.decisions, ['approve', 'reject']);
});

test('parseBatch: one object or items, max 100', () => {
  assert.equal(parseBatch({ a: 1 }).items.length, 1);
  assert.equal(parseBatch({ items: [{}, {}] }).items.length, 2);
  assert.ok(parseBatch({ items: Array(101).fill({}) }).error);
  assert.ok(parseBatch([]).error);
});

test('auth gate: connector tokens open only POST /api/ingest/*; sessions cannot ingest', () => {
  const cfg = { sessionSecret: 'x'.repeat(40), isConnectorToken: t => t === 'tok-cc' };
  const base = { method: 'POST', pathname: '/api/ingest/agents', host: 'h', origin: null, cookie: undefined, authorization: 'Bearer tok-cc' };
  assert.equal(authDecide(base, cfg), 'allow');
  assert.equal(authDecide({ ...base, pathname: '/api/roster', method: 'GET' }, cfg), 'unauthorized');
  assert.equal(authDecide({ ...base, pathname: '/api/approvals/x/decide' }, cfg), 'unauthorized');
  assert.equal(authDecide({ ...base, authorization: 'Bearer other' }, cfg), 'unauthorized');
  assert.equal(authDecide({ ...base, method: 'GET' }, cfg), 'unauthorized');
});

const db = () => { const d = new DatabaseSync(':memory:'); initIngestSchema(d); return d; };
const appr = (o = {}) => ({ externalId: 'd1', title: 'T', kind: 'social_post', media: [], state: 'pending', decisions: ['approve', 'reject'], sideEffect: 'external', confirmText: 'Publishes now.', ...o });

test('decide gate: 409 without confirmed, ok when confirmed, 409 when not pending', () => {
  const item = { state: 'pending', decisions: ['approve', 'reject'], sideEffect: 'external', confirmText: 'Publishes now.' };
  const g = gateDecision(item, 'approve', undefined);
  assert.equal(g.status, 409);
  assert.equal(g.body.confirmText, 'Publishes now.');
  assert.equal(gateDecision(item, 'approve', 'true').status, 409, 'must be boolean true');
  assert.equal(gateDecision(item, 'approve', true), null);
  assert.equal(gateDecision(item, 'reject', undefined), null, 'rejecting has no side effect');
  assert.equal(gateDecision({ ...item, sideEffect: 'none' }, 'approve', undefined), null);
  assert.equal(gateDecision({ ...item, state: 'deciding' }, 'approve', true).status, 409);
  assert.equal(gateDecision({ ...item, decisions: [] }, 'approve', true).status, 400);
});

test('double decide: the atomic claim succeeds exactly once', () => {
  const d = db();
  upsertApproval(d, 'self', 'social', appr());
  assert.equal(claimApproval(d, 'self', 'social', 'd1'), true);
  assert.equal(claimApproval(d, 'self', 'social', 'd1'), false);
  assert.equal(listApprovalItems(d, 'self', 'social')[0].state, 'deciding');
  finishApproval(d, 'self', 'social', 'd1', 'approved', '{"output":"posted"}');
  const [it] = listApprovalItems(d, 'self', 'social');
  assert.equal(it.state, 'approved');
  assert.equal(it.result, 'posted');
  assert.ok(it.decidedAt);
  assert.deepEqual(it.decisions, []);
  assert.equal(claimApproval(d, 'self', 'social', 'd1'), false);
});

test('re-post is idempotent and a source cannot undo a decision with pending', () => {
  const d = db();
  const t = Date.now();
  upsertApproval(d, 'self', 'social', appr(), t);
  upsertApproval(d, 'self', 'social', appr({ title: 'T2' }), t);
  assert.equal(listApprovalItems(d, 'self', 'social').length, 1);
  claimApproval(d, 'self', 'social', 'd1', t);
  upsertApproval(d, 'self', 'social', appr(), t + 1000); // the source re-posts pending mid-decision
  assert.equal(listApprovalItems(d, 'self', 'social')[0].state, 'deciding');
  upsertApproval(d, 'self', 'social', appr({ state: 'approved' }), t + 2000); // terminal state from the source wins
  assert.equal(listApprovalItems(d, 'self', 'social')[0].state, 'approved');
  upsertApproval(d, 'self', 'social', appr(), t + 3000);
  assert.equal(listApprovalItems(d, 'self', 'social')[0].state, 'approved');
  assert.equal(listApprovalItems(d, 'other', 'social').length, 0, 'tenant scoped');

  assert.equal(mergeState({ state: 'deciding', claimedAtMs: 0 }, 'pending', 20 * 60_000), 'pending', 'stuck deciding is released');
});

test('ingested agents are idempotent per (tenant, source, externalId) and source-scoped', () => {
  const d = db();
  const a = { externalId: 'cc@pc', name: 'Claude Code', status: 'running', team: 'Coding' };
  upsertIngestAgent(d, 'self', 'cc', a);
  upsertIngestAgent(d, 'self', 'cc', { ...a, task: 'refactor' });
  upsertIngestAgent(d, 'self', 'pi', a);
  const rows = listIngestAgents(d, 'self', 'cc');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'cc:cc@pc');
  assert.equal(rows[0].task, 'refactor');
  assert.equal(stricter('none', 'external'), 'external');
  assert.equal(stricter('irreversible', 'external'), 'irreversible');
});

test('DASH_INGEST_TOKEN gets a visible legacy connector, once, and never replaces a configured one', () => {
  const c = withLegacyConnector(cfg(), { DASH_INGEST_TOKEN: 'x' });
  assert.deepEqual(c.connectors.filter(k => k.id === 'legacy').map(k => k.accepts), [['agents', 'activity', 'approvals']]);
  assert.equal(withLegacyConnector(c, { DASH_INGEST_TOKEN: 'x' }).connectors.length, c.connectors.length);
  assert.equal(withLegacyConnector(cfg(), {}).connectors.some(k => k.id === 'legacy'), false);
});
