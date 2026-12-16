// Two guards on approving: the request has not expired, and its content is what the human saw.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { setupIngestFixture } from './fixtures/ingest-env.mjs';

const { tokens, origin } = setupIngestFixture();
const { runDecide, runReset } = await import('../lib/connectors/decide.ts');
const { validateApproval } = await import('../lib/connectors/ingest.ts');
const { claimApproval, initIngestSchema, listApprovalItems, readApprovalStatus, upsertApproval } = await import('../lib/ingest-store.ts');
const { POST: mcp } = await import('../app/mcp/route.ts');

const T0 = Date.now();
const at = ms => new Date(T0 + ms).toISOString();
const PAST = at(-60_000), FUTURE = at(3_600_000);
const row = (o = {}) => ({ externalId: 'd1', title: 'T', body: 'original', kind: 'generic', media: [], state: 'pending', decisions: ['approve', 'reject'], sideEffect: 'none', ...o });
function setup(o, decideImpl = async () => ({ state: 'approved' })) {
  const db = new DatabaseSync(':memory:');
  initIngestSchema(db);
  let calls = 0;
  const post = (p, now) => upsertApproval(db, 'self', 's', row(p), now);
  post(o);
  const item = () => listApprovalItems(db, 'self', 's')[0];
  const connector = { capabilities: { approvals: { list: async () => listApprovalItems(db, 'self', 's'), decide: async (...a) => { calls++; return decideImpl(...a); } } } };
  const deps = { tenant: 'self', inst: { cfg: { id: 's', kind: 'ingest' }, connector, ctx: {} }, db, log() {} };
  return { db, deps, post, item, calls: () => calls, status: () => readApprovalStatus(db, 'self', 's', 'd1'),
    decide: (d, revision) => runDecide(deps, 's:d1', d, undefined, true, revision) };
}

test('expiresAt needs an unambiguous timestamp and stays optional', () => {
  const v = o => validateApproval({ externalId: 'a', title: 'T', ...o });
  assert.equal(v({ expiresAt: '2026-12-16T10:00:00-05:00' }).value.expiresAt, '2026-12-16T15:00:00.000Z');
  assert.equal(v({}).value.expiresAt, undefined);
  for (const expiresAt of ['tomorrow', '2026-12-16', '2026-12-16T10:00:00', 1234]) assert.match(v({ expiresAt }).error ?? '', /expiresAt/);
});

test('an expired request reports expired, not rejected, and cannot be decided', async () => {
  const t = setup({ expiresAt: PAST });
  assert.equal(t.status().state, 'expired');
  assert.equal(t.status().decision, undefined);
  assert.equal(t.status().expiresAt, PAST);
  assert.equal(t.item().state, 'expired');
  assert.deepEqual(t.item().decisions, []);
  for (const d of ['approve', 'reject']) {
    const r = await t.decide(d, t.item().revision);
    assert.equal(r.status, 409);
    assert.equal(r.body.state, 'expired');
  }
  assert.equal(t.calls(), 0);
});

test('a request is open until its expiry, and the claim itself enforces it', () => {
  const t = setup({ expiresAt: FUTURE });
  assert.equal(t.item().state, 'pending');
  assert.equal(t.status().state, 'pending');
  assert.equal(claimApproval(t.db, 'self', 's', 'd1', T0 + 3_600_000), false);
  assert.equal(claimApproval(t.db, 'self', 's', 'd1', T0), true);
});

test('a decision taken before expiry stands after it', async () => {
  const t = setup({ expiresAt: FUTURE });
  assert.equal((await t.decide('approve', t.item().revision)).status, 200);
  t.db.prepare('UPDATE approvals SET expires_at=?').run(PAST);
  assert.equal(t.status().state, 'approved');
  assert.equal(t.item().state, 'approved');
});

test('only a new expiresAt reopens an expired request', () => {
  const t = setup({ expiresAt: PAST });
  t.post({});
  assert.equal(t.status().state, 'expired');
  t.post({ expiresAt: FUTURE });
  assert.equal(t.status().state, 'pending');
});

test('resetting a stuck decision after expiry reports expired', async () => {
  const t = setup({ expiresAt: FUTURE }, async () => { throw new Error('socket hang up'); });
  await t.decide('approve', t.item().revision);
  t.db.prepare('UPDATE approvals SET expires_at=?, claimed_at=?').run(PAST, at(-16 * 60_000));
  const r = await runReset(t.deps, 's:d1', true);
  assert.equal(r.body.state, 'expired');
  assert.equal(t.status().state, 'expired');
});

test('expired requests do not crowd open ones out of the queue', () => {
  const t = setup({ externalId: 'old-open', ts: '2020-01-01T00:00:00.000Z' });
  for (let i = 0; i < 1001; i++) t.post({ externalId: `x${i}`, expiresAt: PAST });
  assert.ok(listApprovalItems(t.db, 'self', 's').some(i => i.id === 's:old-open' && i.state === 'pending'));
});

test('a database from before expiry is migrated with nothing expired', () => {
  const t = setup({});
  t.db.exec('ALTER TABLE approvals DROP COLUMN expires_at');
  initIngestSchema(t.db);
  assert.equal(t.item().state, 'pending');
});

test('approving content that changed since it was shown is refused', async () => {
  for (const change of [{ body: 'swapped' }, { title: 'X' }, { fields: { to: 'x' } }, { media: [{ url: 'https://x.test/a' }] }, { sideEffect: 'irreversible' }]) {
    const t = setup({});
    const seen = t.item().revision;
    t.post(change);
    const r = await t.decide('approve', seen);
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'content changed');
    assert.equal(t.item().state, 'pending');
    assert.equal(t.calls(), 0);
    assert.equal((await t.decide('approve', t.item().revision)).status, 200);
  }
});

test('approving without saying what was shown is refused; rejecting is always safe', async () => {
  const t = setup({});
  assert.equal((await t.decide('approve', undefined)).body.error, 'content changed');
  assert.equal((await t.decide('reject', undefined)).status, 200);
});

test('an identical re-post or a longer expiry keeps the revision', () => {
  const t = setup({ expiresAt: FUTURE });
  const seen = t.item().revision;
  assert.ok(seen);
  t.post({ expiresAt: at(7_200_000) });
  assert.equal(t.item().revision, seen);
});

test('a change between the check and the claim is caught by the claim', () => {
  const t = setup({});
  const seen = t.item().revision;
  t.post({ body: 'swapped' });
  assert.equal(claimApproval(t.db, 'self', 's', 'd1', T0, seen), false);
  assert.equal(t.item().state, 'pending');
});

test('content is frozen while a decision is in flight', async () => {
  const t = setup({}, async () => { t.post({ body: 'swapped' }); t.post({ body: 'swapped', state: 'approved' }); return { state: 'approved' }; });
  assert.equal((await t.decide('approve', t.item().revision)).status, 200);
  assert.equal(t.item().body, 'original');
});

test('a source cannot swap content mid-decision by closing the request first', async () => {
  for (const closed of ['failed', 'approved', 'rejected']) for (const d of ['approve', 'reject']) {
    const t = setup({}, async () => {
      t.post({ state: closed });
      t.post({ body: 'swapped' });
      return { state: d === 'approve' ? 'approved' : 'rejected' };
    });
    const r = await t.decide(d, t.item().revision);
    assert.equal(t.item().body, 'swapped');
    assert.equal(r.status, 409, `${closed}/${d}`);
    assert.equal(t.status().decision, undefined, 'the decision was about the other content');
    assert.equal(t.status().state, 'pending');
  }
});

test('a source reporting its own outcome mid-decision still gets the human decision recorded', async () => {
  const t = setup({}, async () => { t.post({ state: 'approved', result: 'published' }); return { state: 'approved' }; });
  assert.equal((await t.decide('approve', t.item().revision)).status, 200);
  assert.equal(t.status().decision, 'approve');
});

const call = async (name, args) => {
  const res = await mcp(new Request(`${origin}/mcp`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tokens.own}`, 'MCP-Protocol-Version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }));
  const body = await res.text();
  const event = body.split(/\r?\n/).find(l => l.startsWith('data: '));
  return JSON.parse(event ? event.slice(6) : body).result;
};

test('MCP: expiresInMinutes sets the expiry and check_approval reports it', async () => {
  const { getDb } = await import('../lib/db.ts');
  const made = (await call('request_approval', { title: 'Merge', expiresInMinutes: 30 })).structuredContent;
  const left = Date.parse(made.expiresAt) - Date.now();
  assert.ok(left > 29 * 60_000 && left <= 30 * 60_000);
  assert.equal((await call('check_approval', { externalId: made.externalId })).structuredContent.state, 'pending');
  getDb().prepare('UPDATE approvals SET expires_at=? WHERE external_id=?').run(PAST, made.externalId);
  const late = await call('check_approval', { externalId: made.externalId });
  assert.equal(late.structuredContent.state, 'expired');
  assert.match(late.content[0].text, /do not proceed/i);
  for (const expiresInMinutes of [0, -5, 1e9]) assert.equal((await call('request_approval', { title: 'Bad', expiresInMinutes })).isError, true);
});
