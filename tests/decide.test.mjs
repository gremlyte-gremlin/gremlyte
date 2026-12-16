import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { runDecide as decideRevision, runReset } from '../lib/connectors/decide.ts';
import { NotSentError } from '../lib/connectors/types.ts';
import { initIngestSchema, upsertApproval, listApprovalItems } from '../lib/ingest-store.ts';

// Approve exactly what the queue shows now; stale revisions are covered in approval-expiry.test.mjs.
const runDecide = (deps, id, ...rest) => decideRevision(deps, id, ...rest, listApprovalItems(deps.db, 'self', 'social')[0].revision);
const setup = (decideImpl, sideEffect = 'external') => {
  const db = new DatabaseSync(':memory:');
  initIngestSchema(db);
  upsertApproval(db, 'self', 'social', { externalId: 'd1', title: 'T', kind: 'social_post', media: [], state: 'pending', decisions: ['approve', 'reject'], sideEffect });
  const logs = [];
  let calls = 0;
  const connector = { capabilities: { approvals: {
    list: async () => listApprovalItems(db, 'self', 'social'),
    decide: async (...a) => { calls++; return decideImpl(...a); },
  } } };
  const deps = { tenant: 'self', inst: { cfg: { id: 'social', kind: 'ingest' }, connector, ctx: {} }, db, log: e => logs.push(e) };
  return { db, deps, logs, calls: () => calls, state: () => listApprovalItems(db, 'self', 'social')[0] };
};

test('decide: success records the outcome, logs it, and closes the item', async () => {
  const t = setup(async () => ({ state: 'approved', result: 'posted' }));
  const r = await runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  assert.equal(r.status, 200);
  assert.equal(t.state().state, 'approved');
  assert.equal(t.logs.length, 1);
  assert.equal(t.logs[0].action, 'approval_approve');
});

test('decide: without confirmed the gate stops it before any claim or upstream call', async () => {
  const t = setup(async () => ({ state: 'approved' }));
  const r = await runDecide(t.deps, 'social:d1', 'approve', undefined, undefined);
  assert.equal(r.status, 409);
  assert.equal(t.calls(), 0);
  assert.equal(t.state().state, 'pending');
});

test('decide: a failure before the send releases the claim so it can be retried', async () => {
  let fail = true;
  const t = setup(async () => { if (fail) throw new NotSentError('could not reach the source'); return { state: 'approved' }; });
  const r = await runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  assert.equal(r.status, 502);
  assert.equal(r.body.delivery, 'not-sent');
  assert.equal(t.state().state, 'pending');
  assert.equal(t.state().claimedAt, undefined);
  fail = false;
  assert.equal((await runDecide(t.deps, 'social:d1', 'approve', undefined, true)).status, 200);
});

test('decide: an ambiguous failure keeps the claim (no double publish) and reset releases it', async () => {
  const t = setup(async () => { throw new Error('socket hang up'); });
  const r = await runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  assert.equal(r.status, 504);
  assert.equal(r.body.delivery, undefined);
  assert.equal(t.state().state, 'deciding');
  assert.ok(t.state().claimedAt);
  const later = { ...t.deps, now: Date.parse(t.state().claimedAt) + 16 * 60_000 };
  assert.equal((await runReset(later, 'social:d1', undefined)).status, 409, 'reset needs confirmed');
  assert.equal((await runReset(later, 'social:d1', true)).status, 200);
  assert.equal(t.state().state, 'pending');
  assert.equal((await runReset(later, 'social:d1', true)).status, 409, 'only a deciding item can be reset');
});

test('decide: a second decide while the first is in flight is rejected and calls upstream once', async () => {
  let release;
  const t = setup(() => new Promise(res => { release = () => res({ state: 'approved' }); }));
  const first = runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  await new Promise(r => setTimeout(r, 10));
  const second = await runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  assert.equal(second.status, 409);
  release();
  assert.equal((await first).status, 200);
  assert.equal(t.calls(), 1);
  assert.equal((await runDecide(t.deps, 'social:d1', 'approve', undefined, true)).status, 409, 'already approved');
});

test('re-post does not extend the deciding window: claimed_at drives the 15 minute release', async () => {
  const t = setup(async () => { throw new Error('socket hang up'); });
  await runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  const row = { externalId: 'd1', title: 'T', kind: 'social_post', media: [], state: 'pending', decisions: ['approve', 'reject'], sideEffect: 'external' };
  const claimed = Date.parse(t.state().claimedAt);
  for (let m = 1; m <= 14; m++) upsertApproval(t.db, 'self', 'social', row, claimed + m * 60_000); // the source re-posts every minute
  assert.equal(t.state().state, 'deciding');
  upsertApproval(t.db, 'self', 'social', row, claimed + 16 * 60_000);
  assert.equal(t.state().state, 'pending');
});

test('reset: refused while the claim is younger than the stale threshold, allowed after', async () => {
  const t = setup(async () => { throw new Error('socket hang up'); });
  await runDecide(t.deps, 'social:d1', 'approve', undefined, true);
  const claimed = Date.parse(t.state().claimedAt);
  const early = await runReset({ ...t.deps, now: claimed + 60_000 }, 'social:d1', true);
  assert.equal(early.status, 409);
  assert.match(early.body.error, /may still be in flight/);
  assert.equal(t.state().state, 'deciding');
  assert.equal((await runReset({ ...t.deps, now: claimed + 16 * 60_000 }, 'social:d1', true)).status, 200);
});

test('a missing claimed_at falls back to updated_at and never releases on bad data', () => {
  const t = setup(async () => ({ state: 'approved' }));
  const row = { externalId: 'd1', title: 'T', kind: 'social_post', media: [], state: 'pending', decisions: ['approve', 'reject'], sideEffect: 'external' };
  t.db.prepare(`UPDATE approvals SET state='deciding', claimed_at=NULL, updated_at='2026-01-01T00:00:00.000Z' WHERE external_id='d1'`).run();
  const t0 = Date.parse('2026-01-01T00:00:00.000Z');
  upsertApproval(t.db, 'self', 'social', row, t0 + 60_000);
  assert.equal(t.state().state, 'deciding', 'young by updated_at');
  upsertApproval(t.db, 'self', 'social', row, t0 + 16 * 60_000);
  assert.equal(t.state().state, 'pending', 'old by updated_at');
  t.db.prepare(`UPDATE approvals SET state='deciding', claimed_at='garbage' WHERE external_id='d1'`).run();
  upsertApproval(t.db, 'self', 'social', row, t0 + 99 * 60 * 60_000);

  assert.equal(t.state().state, 'deciding', 'unparseable time: never release');
  // migration backfill
  t.db.prepare(`UPDATE approvals SET claimed_at=NULL WHERE external_id='d1'`).run();
  initIngestSchema(t.db);
  assert.equal(t.state().claimedAt, '2026-01-01T00:00:00.000Z'.replace(/.*/, t.db.prepare(`SELECT updated_at u FROM approvals`).get().u));
});

test('notSent only for pre-send codes across the whole cause chain', async () => {
  const { ingest } = await import('../lib/connectors/builtin/ingest.ts');
  const mk = err => ingest({ id: 'h', kind: 'ingest', accepts: ['approvals'], approvals: { decide: { method: 'POST', url: 'https://x/{id}/{action}' } } }, { fetch: async () => { throw err; }, store: {} });
  const run = async err => mk(err).capabilities.approvals.decide({}, { id: 'h:d1' }, 'approve').then(() => null, e => e.name);
  const code = c => Object.assign(new Error('x'), { code: c });
  assert.equal(await run(new TypeError('fetch failed', { cause: code('ECONNREFUSED') })), 'NotSentError');
  assert.equal(await run(new TypeError('fetch failed', { cause: new Error('wrap', { cause: code('ENOTFOUND') }) })), 'NotSentError');
  assert.equal(await run(new TypeError('fetch failed', { cause: new AggregateError([code('ECONNREFUSED'), code('ENOTFOUND')]) })), 'NotSentError');
  assert.equal(await run(new TypeError('fetch failed', { cause: new AggregateError([code('ECONNREFUSED'), code('ETIMEDOUT')]) })), 'TypeError');
  assert.equal(await run(code('ECONNRESET')), 'Error');
});
