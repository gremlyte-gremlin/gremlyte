import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initIngestSchema, listApprovalItems, upsertApproval } from '../lib/ingest-store.ts';

const dir = mkdtempSync(join(tmpdir(), 'gremlyte-config-'));
process.env.SQLITE_DATA_DIR = dir;
delete process.env.SQLITE_PATH;
delete process.env.GREMLYTE_SECRET_KEY;
process.env.GREMLYTE_CONFIG = join(dir, 'gremlyte.config.yaml');
process.env.GREMLYTE_INFRA = 'Power=http://power.test/health';
writeFileSync(process.env.GREMLYTE_CONFIG, `connectors:
  - { id: FromFile, kind: ingest, token: file-test-token }
infra:
  - { name: File service, url: 'http://file.test/health' }
`);
const { getDb } = await import('../lib/db.ts');
const { encryptSecrets, decryptSecrets } = await import('../lib/connector-secrets.ts');
const { getConfig, reloadConfig, mergeConfig, loadConfig } = await import('../lib/connectors/config.ts');
const { resolveIngestToken } = await import('../lib/connectors/ingest.ts');
const { deleteInfra, deleteSource, rotateToken, saveInfra, saveSource, sourceView } = await import('../lib/managed-config.ts');
const { outboundUrl, outboundFetch } = await import('../lib/outbound.ts');
// Start from a database with both the rollback table and an existing approval.
const previous = new DatabaseSync(join(dir, 'gremlyte.db'));
previous.exec("CREATE TABLE retired_drafts (id TEXT PRIMARY KEY, text TEXT); INSERT INTO retired_drafts VALUES ('old', 'Rollback data');");
initIngestSchema(previous);
upsertApproval(previous, 'self', 'social', { externalId: 'old', title: 'Existing draft', kind: 'social_post', state: 'pending', decisions: ['approve', 'reject'], media: [] });
previous.close();
const db = getDb();
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test('connector key file and AES-GCM round trip, wrong key, changed record id and tamper', () => {
  const value = { token: 'example-key', bearer: 'example-bearer' };
  const encrypted = encryptSecrets('a', value);
  const path = join(dir, 'secret.key');
  assert.equal(readFileSync(path).length, 32);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.match(encrypted, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.notEqual(encryptSecrets('a', value), encrypted);
  assert.deepEqual(decryptSecrets('a', encrypted), value);
  assert.throws(() => decryptSecrets('b', encrypted));
  assert.throws(() => decryptSecrets('a', encrypted + 'A'));
  process.env.GREMLYTE_SECRET_KEY = randomBytes(32).toString('base64url');
  try {
    assert.throws(() => decryptSecrets('a', encrypted));
    assert.deepEqual(decryptSecrets('a', encryptSecrets('a', value)), value);
  } finally { delete process.env.GREMLYTE_SECRET_KEY; }
  assert.ok(existsSync(path));
});

test('SQLite retains retired connector rows byte-for-byte and the server logs their removal from config', t => {
  const kinds = ['openclaw', 'paperclip', 'redis-alerts'];
  const insert = db.prepare('INSERT INTO connectors VALUES (?, ?, ?, ?, ?, ?)');
  for (const kind of kinds) insert.run(kind, kind, '{}', 'old-encrypted-secret', 'created', 'updated');
  const rows = () => db.prepare('SELECT * FROM connectors ORDER BY id').all();
  const before = rows();
  const yaml = readFileSync(process.env.GREMLYTE_CONFIG, 'utf8');
  writeFileSync(process.env.GREMLYTE_CONFIG, yaml.replace('infra:', '  - { id: OldYaml, kind: redis-alerts }\ninfra:'));
  const warn = t.mock.method(console, 'warn', () => {});
  const push = { kind: 'ingest', name: 'Paperclip', agents: 'on' };
  try {
    reloadConfig();
    assert.deepEqual(getConfig().connectors.map(c => c.id), ['FromFile']);
    assert.ok(warn.mock.calls.some(call => call.arguments.join(' ').includes('removed kind "redis-alerts" skipped (YAML)')));
    for (const kind of kinds) {
      assert.ok(warn.mock.calls.some(call => call.arguments.join(' ').includes(`removed kind "${kind}" skipped (SQLite)`)));
    }
    assert.throws(() => saveSource(push), /already in use/);
    assert.throws(() => saveSource(push, 'paperclip'), /not found/);
    assert.throws(() => rotateToken('paperclip'), /not found/);
    assert.throws(() => deleteSource('paperclip'), /not found/);
    assert.deepEqual(rows(), before);
  } finally {
    for (const kind of kinds) db.prepare('DELETE FROM connectors WHERE id = ?').run(kind);
    writeFileSync(process.env.GREMLYTE_CONFIG, yaml);
    reloadConfig();
  }
});

test('merge origins, source and infra collisions, reload, redaction, rotation and deletion', () => {
  const start = getConfig();
  const push = { kind: 'ingest', name: 'My Agent', preset: 'Pi', team: 'Tools', color: '6', agents: 'on', approvals: 'on',
    callbackUrl: 'http://service.test/decide/{id}/{action}', callbackBearer: 'test-callback-key' };
  assert.throws(() => saveSource({ ...push, name: 'FromFile' }), /already in use/);
  const created = saveSource(push);
  assert.equal(created.id, 'my-agent');
  assert.match(created.token, /^[\w-]{43}$/);
  assert.throws(() => saveSource(push), /already in use/);
  const next = getConfig();
  assert.notEqual(next, start);
  assert.deepEqual(next.connectors.map(c => [c.id, c.origin]), [['FromFile', 'file'], ['my-agent', 'ui']]);
  const row = db.prepare('SELECT * FROM connectors WHERE id = ?').get('my-agent');
  assert.ok(!JSON.stringify(row).includes(created.token));
  assert.ok(!JSON.stringify(row).includes(push.callbackBearer));
  assert.equal(next.connectors[1].approvals.decide.bearer, push.callbackBearer);
  const view = JSON.stringify(sourceView(next.connectors[1]));
  assert.ok(!view.includes(created.token) && !view.includes(push.callbackBearer));
  assert.equal(resolveIngestToken(created.token, next).connectorId, 'my-agent');
  const rotated = rotateToken('my-agent');
  assert.notEqual(rotated, created.token);
  assert.equal(resolveIngestToken(created.token, getConfig()), null);
  assert.equal(resolveIngestToken(rotated, getConfig()).connectorId, 'my-agent');
  assert.equal(saveSource({ ...push, callbackBearer: '' }, created.id).token, undefined);
  assert.equal(getConfig().connectors[1].approvals.decide.bearer, push.callbackBearer);
  assert.throws(() => mergeConfig(loadConfig({ GREMLYTE_CONFIG: process.env.GREMLYTE_CONFIG }), [{ ...row, id: 'FromFile' }], []), /already exists/);
  assert.throws(() => saveInfra({ name: 'POWER', url: 'http://power-new.test/' }), /already exists/);
  assert.throws(() => saveInfra({ name: 'file service', url: 'http://file.test/' }), /already exists/);
  const id = saveInfra({ name: 'Local box', url: 'http://172.16.1.20:9000/health?q=1' });
  assert.deepEqual(getConfig().infra.map(s => s.origin), ['file', 'env', 'ui']);
  assert.match(getConfig().infra.find(s => s.id === id).url, /\?q=1$/);
  saveInfra({ name: 'Local box', url: 'http://172.16.1.20:9000/ready' }, id);
  assert.match(getConfig().infra.find(s => s.id === id).url, /ready$/);
  deleteInfra(id);
  deleteSource('my-agent');
  assert.equal(resolveIngestToken(rotated, getConfig()), null);
  reloadConfig();
});

test('a UI-managed source inherits existing approvals without changing the rollback table', () => {
  const input = { kind: 'ingest', name: 'social', approvals: 'on' };
  assert.throws(() => saveSource({ ...input, name: 'legacy' }), /already in use/);
  const source = saveSource(input);
  try {
    assert.equal(source.id, 'social');
    const auth = resolveIngestToken(source.token, getConfig());
    assert.equal(auth.connectorId, 'social');
    assert.deepEqual(auth.accepts, ['approvals']);
    assert.deepEqual(listApprovalItems(db, auth.tenantId, auth.connectorId).map(item => [item.id, item.title]), [['social:old', 'Existing draft']]);
    assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE name='retired_drafts'").get().sql, 'CREATE TABLE retired_drafts (id TEXT PRIMARY KEY, text TEXT)');
    assert.equal(db.prepare("SELECT text FROM retired_drafts WHERE id='old'").get().text, 'Rollback data');
  } finally { deleteSource(source.id); }
});

test('UI callback timeouts default to five seconds and store validated seconds as milliseconds', () => {
  const input = { kind: 'ingest', name: 'Publisher', approvals: 'on', callbackUrl: 'https://publisher.test/drafts/{id}/{action}' };
  for (const value of [0, 301, 'not a number', '', 5.5, null]) {
    assert.throws(() => saveSource({ ...input, callbackTimeoutSeconds: value }), /5 to 300 seconds/);
  }
  const { id } = saveSource(input);
  const connector = () => getConfig().connectors.find(c => c.id === id);
  try {
    assert.equal(connector().approvals.decide.timeoutMs, 5000);
    assert.equal(sourceView(connector()).callbackTimeoutSeconds, 5);
    saveSource({ ...input, callbackTimeoutSeconds: '200' }, id);
    assert.equal(connector().approvals.decide.timeoutMs, 200_000);
    assert.equal(sourceView(connector()).callbackTimeoutSeconds, 200);
    saveSource({ ...input, callbackTimeoutSeconds: 300 }, id);
    assert.equal(connector().approvals.decide.timeoutMs, 300_000);
  } finally { deleteSource(id); }
});

test('outbound policy permits HTTP on the LAN, blocks unsafe addresses and never follows redirects', async () => {
  for (const ip of ['169.254.0.12', '[fe80::12]', '[fd00:ec2::254]', '[::ffff:169.254.169.254]', 'metadata.google.internal.']) {
    assert.throws(() => outboundUrl(`http://${ip}/health`), /metadata/);
  }
  assert.throws(() => outboundUrl('file:///data/secret.key'));
  assert.throws(() => outboundUrl('https://user:pw@host.test/'));
  assert.equal(outboundUrl('http://172.16.1.2/health').hostname, '172.16.1.2');

  let reached = 0;
  const server = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/secret' }); res.end(); }
    else if (req.url === '/ok') res.end('ok');
    else { reached++; res.end('not expected'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://localhost:${server.address().port}`;
    assert.equal(await (await outboundFetch(base + '/ok')).text(), 'ok');
    await assert.rejects(outboundFetch(base + '/redirect'), /Redirects are not allowed/);
    const redirect = await outboundFetch(base + '/redirect', { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    await redirect.body?.cancel();
    assert.equal(reached, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
