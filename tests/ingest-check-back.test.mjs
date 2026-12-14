import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from '../lib/auth.ts';
import { setupIngestFixture } from './fixtures/ingest-env.mjs';

const { tokens, origin } = setupIngestFixture();
const { getDb } = await import('../lib/db.ts');
const { claimApproval, finishApproval, listApprovalItems, upsertApproval } = await import('../lib/ingest-store.ts');
const { POST } = await import('../app/api/ingest/[kind]/route.ts');
const { GET } = await import('../app/api/ingest/approvals/[externalId]/route.ts');
const headers = token => ({ Authorization: `Bearer ${token}` });
const check = (externalId, auth = headers(tokens.own)) => GET(new Request(`${origin}/api/ingest/approvals/${encodeURIComponent(externalId)}`, { headers: auth }),
  { params: Promise.resolve({ externalId }) });
const post = (body, token = tokens.own) => POST(new Request(`${origin}/api/ingest/approvals`, {
  method: 'POST', headers: headers(token), body: JSON.stringify(body),
}), { params: Promise.resolve({ kind: 'approvals' }) });

test('approval check-back is scoped, uncached and returns no approval content', async () => {
  assert.equal((await post({ externalId: 'own', title: 'private title', body: 'private body', fields: { internal: 'private field' },
    media: [{ url: `${origin}/private`, alt: 'private media' }] })).status, 200);
  assert.equal((await post({ externalId: 'other-source', title: 'Different source' }, tokens.other)).status, 200);
  upsertApproval(getDb(), 'another-tenant', 'own', { externalId: 'other-tenant', kind: 'generic', title: 'Different tenant', state: 'pending', media: [], decisions: ['approve'] });
  const response = await check('own');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const payload = await response.json();
  assert.deepEqual(payload, { externalId: 'own', state: 'pending', updatedAt: payload.updatedAt });
  assert.ok(Number.isFinite(Date.parse(payload.updatedAt)));
  for (const id of ['other-source', 'other-tenant', 'missing']) {
    const hidden = await check(id);
    assert.equal(hidden.status, 404);
    assert.deepEqual(await hidden.json(), { error: 'not found' });
  }
  assert.equal((await check('own', headers(tokens.activity))).status, 403);
  assert.equal((await check('own', { Cookie: 'dash_session=example' })).status, 401);
  for (const id of ['a'.repeat(201), 'has/slash', 'x..y']) assert.equal((await check(id)).status, 400);
});

test('source-written approved state is informational, not a human decision', async () => {
  assert.equal((await post({ externalId: 'source-state', title: 'Await human approval' })).status, 200);
  assert.equal((await post({ externalId: 'source-state', title: 'Source update', state: 'approved', result: 'source report' })).status, 200);
  const response = await check('source-state');
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, { externalId: 'source-state', state: 'pending', sourceState: 'approved', updatedAt: result.updatedAt });
});

test('a REST re-post cannot change content covered by a dashboard decision', async () => {
  const externalId = 'freeze-after-approval';
  const original = { externalId, kind: 'social_post', title: 'Post A', body: 'Original body', fields: { platform: 'A' },
    media: [{ url: `${origin}/original` }], level: 'draft', sideEffect: 'external', confirmText: 'Publish A?' };
  assert.equal((await post(original)).status, 200);
  const db = getDb();
  assert.equal(claimApproval(db, 'qa', 'own', externalId), true);
  finishApproval(db, 'qa', 'own', externalId, 'approved', 'Approved A', undefined, 'approve');
  const item = () => listApprovalItems(db, 'qa', 'own').find(item => item.id === `own:${externalId}`);
  const before = item();
  assert.equal((await post({ externalId, kind: 'generic', title: 'Post B', body: 'Replacement body', fields: { platform: 'B' },
    media: [{ url: `${origin}/replacement` }], level: 'critical', sideEffect: 'irreversible', confirmText: 'Publish B?' })).status, 200);
  assert.deepEqual(item(), before);
  const status = await (await check(externalId)).json();
  assert.equal(status.state, 'approved');
  assert.equal(status.decision, 'approve');
  assert.equal(status.result, 'Approved A');
});

test('reopening a failed approval clears the previous human decision from check-back', async () => {
  const externalId = 'retry-after-failure';
  assert.equal((await post({ externalId, title: 'Try the action' })).status, 200);
  const db = getDb();
  assert.equal(claimApproval(db, 'qa', 'own', externalId), true);
  finishApproval(db, 'qa', 'own', externalId, 'failed', 'Delivery failed', undefined, 'approve');
  const failed = await (await check(externalId)).json();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.decision, 'approve');
  assert.equal(failed.result, 'Delivery failed');

  assert.equal((await post({ externalId, title: 'Retry the action', state: 'pending' })).status, 200);
  const reopened = await (await check(externalId)).json();
  assert.deepEqual(reopened, { externalId, state: 'pending', updatedAt: reopened.updatedAt });
  assert.equal(db.prepare('SELECT title FROM approvals WHERE tenant_id=? AND source=? AND external_id=?').get('qa', 'own', externalId).title, 'Retry the action');
  assert.equal(claimApproval(db, 'qa', 'own', externalId), true);
});

test('proxy rules allow only the new GET with a source token, including legacy', async () => {
  const session = { userId: 'admin', role: 'admin' };
  const input = { host: 'gremlyte.test', origin: null, session: null, setupMode: false, method: 'GET' };
  const cfg = { ingestToken: tokens.legacy, isConnectorToken: token => token === tokens.own };
  const pathname = '/api/ingest/approvals/legacy-id';
  assert.equal(decide({ ...input, pathname, authorization: null, session }, cfg), 'unauthorized');
  for (const token of [tokens.own, tokens.legacy]) {
    for (const [path, expected] of [[pathname, 'allow'], ['/api/ingest/approvals', 'unauthorized'], ['/api/ingest/agents/id', 'unauthorized'],
      ['/api/ingest/approvals/id/extra', 'unauthorized'], ['/api/approvals', 'unauthorized']]) {
      assert.equal(decide({ ...input, pathname: path, authorization: `Bearer ${token}` }, cfg), expected);
    }
  }
  assert.equal((await post({ externalId: 'legacy-id', title: 'Legacy check-back' }, tokens.legacy)).status, 200);
  assert.equal((await check('legacy-id', headers(tokens.legacy))).status, 200);
  assert.equal((await check('legacy-id')).status, 404);
});
