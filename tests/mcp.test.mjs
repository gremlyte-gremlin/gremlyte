import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { setupIngestFixture } from './fixtures/ingest-env.mjs';

const { tokens, origin } = setupIngestFixture();
const { POST: mcp, GET } = await import('../app/mcp/route.ts');
const { POST: ingestPost } = await import('../app/api/ingest/[kind]/route.ts');
const { GET: tasksGet, POST: tasksPost } = await import('../app/api/ingest/tasks/route.ts');
const { getDb } = await import('../lib/db.ts');
const { getConfig } = await import('../lib/connectors/config.ts');
const { runDecide } = await import('../lib/connectors/decide.ts');
const { ingest } = await import('../lib/connectors/builtin/ingest.ts');
const { listApprovalItems, listIngestAgents } = await import('../lib/ingest-store.ts');
const versions = ['2025-06-18', '2025-11-25'];
const toolNames = ['add_task', 'check_approval', 'list_tasks', 'log_activity', 'report_status', 'request_approval', 'update_task'];
const clientInfo = { name: 'tests', version: '1.0.0' };

function request(method, params, { token = tokens.own, version = versions[1], headers = {} } = {}) {
  return mcp(new Request(`${origin}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(token && { Authorization: `Bearer ${token}` }), 'MCP-Protocol-Version': version, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) }),
  }));
}
async function rpc(method, params, options) {
  const response = await request(method, params, options);
  const body = await response.text();
  assert.equal(response.status, 200, body);
  const event = body.split(/\r?\n/).find(line => line.startsWith('data: '));
  const payload = JSON.parse(event ? event.slice(6) : body);
  assert.equal(payload.error, undefined, body);
  assert.equal(response.headers.has('mcp-session-id'), false);
  return payload.result;
}
const call = (name, args, options) => rpc('tools/call', { name, arguments: args }, options);

function dashboardDecide(id, decision, confirmed) {
  const config = getConfig();
  const cfg = config.connectors.find(c => c.id === 'own');
  const db = getDb();
  const ctx = { store: { approvals: source => listApprovalItems(db, config.tenant, source) } };
  return runDecide({ tenant: config.tenant, inst: { cfg, ctx, connector: ingest(cfg, ctx) }, db, log() {} }, `own:${id}`, decision, undefined, confirmed,
    listApprovalItems(db, config.tenant, 'own').find(i => i.id === `own:${id}`)?.revision);
}

test('MCP serves both 2025 initialize revisions and lists the tools', async () => {
  for (const version of versions) {
    const initialized = await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo }, { version });
    assert.equal(initialized.protocolVersion, version);
    assert.equal(initialized.serverInfo.name, 'gremlyte');
    const { tools } = await rpc('tools/list', {}, { version });
    assert.deepEqual(tools.map(t => t.name).sort(), toolNames);
    assert.equal(Object.hasOwn(tools.find(t => t.name === 'request_approval').inputSchema.properties, 'state'), false);
  }
});

test('MCP also serves the per-request 2026 revision with a JSON response', async () => {
  const version = '2026-07-28';
  const _meta = { [PROTOCOL_VERSION_META_KEY]: version, [CLIENT_INFO_META_KEY]: clientInfo, [CLIENT_CAPABILITIES_META_KEY]: {} };
  const response = await request('tools/list', { _meta }, { version, headers: { 'Mcp-Method': 'tools/list' } });
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.deepEqual(payload.result?.tools.map(t => t.name).sort(), toolNames, JSON.stringify(payload));
});

test('MCP approval round-trip only authorizes after the dashboard confirm gate', async () => {
  const created = await call('request_approval', { title: 'Confirm a test action', sideEffect: 'none' });
  const { externalId } = created.structuredContent;
  assert.match(externalId, /^[\da-f-]{36}$/);
  assert.deepEqual(created.structuredContent, { externalId, state: 'pending', checkAfterSeconds: 15 });
  assert.match(created.content[0].text, /do not proceed until approved/i);
  const checking = await call('check_approval', { externalId });
  assert.equal(checking.structuredContent.state, 'pending');
  assert.match(checking.content[0].text, /still waiting/i);
  assert.equal((await call('check_approval', { externalId }, { token: tokens.other })).isError, true);
  const blocked = await dashboardDecide(externalId, 'approve', false);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.confirmText, 'Confirm the test action.');
  assert.equal((await dashboardDecide(externalId, 'approve', true)).status, 200);
  const decided = (await call('check_approval', { externalId })).structuredContent;
  assert.equal(decided.state, 'approved');
  assert.equal(decided.decision, 'approve');
  assert.ok(decided.decidedAt);
  assert.equal(decided.result, 'The decision is saved for the agent to see the next time it checks.');
  const replay = await call('request_approval', { externalId, title: 'A different action' });
  assert.equal(replay.isError, true);

  const unsolicited = { externalId: 'source-only', title: 'Source update', state: 'approved' };
  const post = await ingestPost(new Request(`${origin}/api/ingest/approvals`, { method: 'POST',
    headers: { Authorization: `Bearer ${tokens.own}` }, body: JSON.stringify(unsolicited) }), { params: Promise.resolve({ kind: 'approvals' }) });
  assert.equal(post.status, 200);
  const sourceOnly = await call('check_approval', { externalId: unsolicited.externalId });
  assert.equal(sourceOnly.structuredContent.state, 'pending');
  assert.equal(sourceOnly.structuredContent.sourceState, 'approved');
  assert.match(sourceOnly.content[0].text, /do not proceed/i);
});

test('MCP check-back reports a saved rejection', async () => {
  const { structuredContent: { externalId } } = await call('request_approval', { title: 'Reject a test action' });
  assert.equal((await dashboardDecide(externalId, 'reject', true)).status, 200);
  const { structuredContent: rejected } = await call('check_approval', { externalId });
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.decision, 'reject');
  assert.equal(rejected.result, 'The decision is saved for the agent to see the next time it checks.');
});

test('MCP rejects unauthorized scopes and validates approval input consistently with REST', async () => {
  const denied = await call('request_approval', { title: 'Example' }, { token: tokens.activity });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /does not accept approvals/);
  assert.equal((await call('request_approval', { title: 'Example', state: 'approved' })).isError, true);
  const bad = { externalId: 'bad-id', title: '  ' };
  const response = await ingestPost(new Request(`${origin}/api/ingest/approvals`, { method: 'POST',
    headers: { Authorization: `Bearer ${tokens.own}` }, body: JSON.stringify(bad) }), { params: Promise.resolve({ kind: 'approvals' }) });
  assert.equal(response.status, 400);
  const { rejected: [rest] } = await response.json();
  const result = await call('request_approval', bad);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, rest.error);
});

test('MCP reports status and activity in the resolved source and tenant', async () => {
  assert.deepEqual((await call('report_status', { name: 'Test Agent', status: 'running' })).structuredContent, { ok: true });
  assert.equal(listIngestAgents(getDb(), 'qa', 'own')[0].id, 'own:own');
  assert.deepEqual(listIngestAgents(getDb(), 'wrong-tenant', 'own'), []);
  assert.deepEqual((await call('log_activity', { agent: 'Test Agent', action: 'Sample action', consequential: true })).structuredContent, { ok: true });
  const log = getDb().prepare(`SELECT tenant_id, source FROM task_log WHERE agent='Test Agent'`).get();
  assert.equal(log.tenant_id, 'qa');
  assert.equal(log.source, 'own');
});

test('MCP rejects bad credentials and Origin, and rate limits a single token', async () => {
  assert.equal((await request('tools/list', {}, { token: 'invalid' })).status, 401);
  assert.equal((await request('tools/list', {}, { token: '', headers: { Cookie: 'dash_session=example' } })).status, 401);
  assert.equal((await request('tools/list', {}, { headers: { Origin: 'https://elsewhere.test' } })).status, 403);
  assert.equal((await request('tools/list', {}, { headers: { Origin: 'http://gremlyte.test' } })).status, 403);
  assert.equal((await request('tools/list', {}, { headers: { Origin: origin } })).status, 200);
  // A 405 still counts as a request; other tokens retain their budgets.
  for (let i = 0; i < 60; i++) {
    assert.equal((await GET(new Request(`${origin}/mcp`, { headers: { Authorization: `Bearer ${tokens.legacy}` } }))).status, 405);
  }
  const limited = await request('tools/list', {}, { token: tokens.legacy });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal((await request('tools/list', {})).status, 200);
});

test('the tasks API needs a key that accepts tasks, and never falls through to approvals', async () => {
  const req = (method, token) => new Request(`${origin}/api/ingest/tasks`, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, ...(method === 'POST' && { body: '{"title":"x"}' }) });
  for (const [method, handler] of [['GET', tasksGet], ['POST', tasksPost]]) {
    assert.equal((await handler(req(method))).status, 401);
    assert.equal((await handler(req(method, 'nope'))).status, 401);
    for (const token of [tokens.own, tokens.legacy]) assert.equal((await handler(req(method, token))).status, 403);
  }
  const viaKind = await ingestPost(req('POST', tokens.own), { params: Promise.resolve({ kind: 'tasks' }) });
  assert.equal(viaKind.status, 404);
  const tool = await call('list_tasks', {});
  assert.equal(tool.isError, true);
});
