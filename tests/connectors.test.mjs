import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, mergeConfig, parseConfig, synthesizeConfig, ConfigError } from '../lib/connectors/config.ts';
import { finalizeAgent, bucketHistory, safeHref } from '../lib/connectors/merge.ts';
test('loadConfig reads GREMLYTE_CONFIG (or MC_CONFIG) when the file exists, else synthesizes', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'mc-')), 'c.yaml');
  writeFileSync(f, 'version: 1\nstaleAfterMin: 5\nconnectors:\n  - id: agent\n    kind: ingest\n    token: ${TOKEN}\n');
  const cfg = loadConfig({ MC_CONFIG: f, TOKEN: 'file-token' });
  assert.equal(cfg.staleAfterMin, 5);
  assert.equal(cfg.connectors[0].token, 'file-token');
  assert.equal(loadConfig({ GREMLYTE_CONFIG: f, TOKEN: 'override-token' }).connectors[0].token, 'override-token');
  assert.deepEqual(loadConfig({ MC_CONFIG: f + '.missing' }).connectors, []);
});

test('${VAR} and ${VAR:-default} substitution; missing var names the connector', () => {
  const y = 'connectors:\n  - id: reporter\n    kind: ingest\n    token: ${TOK}\n    team: ${TEAM:-default-team}\n';
  const ok = parseConfig(y, { TOK: 'test-token' });
  assert.equal(ok.connectors[0].token, 'test-token');
  assert.equal(ok.connectors[0].team, 'default-team');
  assert.equal(parseConfig(y, { TOK: 'x', TEAM: 'Custom' }).connectors[0].team, 'Custom');
  assert.throws(() => parseConfig(y, {}), e => e instanceof ConfigError && /connector "reporter"/.test(e.message) && /\bTOK\b/.test(e.message));
  assert.throws(() => parseConfig(y, { TOK: '' }), /connector "reporter"/);

});

test('validation rejects bad ids, colors, duplicates', () => {
  const base = (c) => `connectors:\n  - ${c}\n`;
  assert.throws(() => parseConfig(base('{ id: "a b", kind: ingest }'), {}), /id must match/);
  assert.throws(() => parseConfig(base('{ id: a, kind: ingest, color: 9 }'), {}), /color/);
  assert.throws(() => parseConfig('connectors:\n  - { id: a, kind: ingest }\n  - { id: a, kind: ingest }\n', {}), /duplicate/);
});

test('YAML skips only retired kinds, before reading their secret references', () => {
  const kinds = ['openclaw', 'paperclip', 'redis-alerts'];
  const config = parseConfig('connectors:\n  - { id: active, kind: ingest }\n' + kinds.map(kind =>
    `  - { id: ${kind}, kind: ${kind}, token: "\${OLD_TOKEN}" }\n`).join(''), {});
  assert.deepEqual(config.connectors.map(c => c.id), ['active']);
  assert.deepEqual(config.notices, kinds.map(kind => `connector "${kind}": removed kind "${kind}" skipped (YAML)`));
});

test('a mistyped kind is still an error in YAML and SQLite', () => {
  assert.throws(() => parseConfig('connectors:\n  - { id: agent, kind: inget }\n', {}), /connector "agent": kind must be "ingest"/);
  assert.throws(() => mergeConfig(synthesizeConfig({}), [
    { id: 'agent', kind: 'inget', config_json: '{}', secrets_enc: null },
  ], []), /connector "agent": kind must be "ingest"/);
});

test('hub STALE rule + status normalization', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const row = (rawStatus, lastSignal) => ({ id: 's:a', source: 's', team: 'T', name: 'A', rawStatus, lastSignal });
  const old = new Date(now - 16 * 60_000).toISOString();
  const fresh = new Date(now - 14 * 60_000).toISOString();
  const stale = finalizeAgent(row('RUNNING', old), 15, now);
  assert.equal(stale.rawStatus, 'STALE'); assert.equal(stale.status, 'unknown');
  assert.equal(finalizeAgent(row('RUNNING', fresh), 15, now).status, 'running');
  assert.equal(finalizeAgent(row('RUNNING', undefined), 15, now).status, 'running');
  assert.equal(finalizeAgent(row('IDLE', old), 15, now).status, 'idle');
  assert.equal(finalizeAgent(row('in progress', old), 15, now).rawStatus, 'STALE');
  assert.equal(finalizeAgent(row('bogus', old), 15, now).status, 'unknown');
  const a = finalizeAgent({ ...row('idle'), color: 9, href: 'javascript:alert(1)', tag: 'x'.repeat(30) }, 15, now);
  assert.equal(a.color, undefined); assert.equal(a.href, undefined); assert.equal(a.tag.length, 12);
  assert.equal(a.historyKey, 's:a');
});

test('safeHref, bucketHistory', () => {
  assert.equal(safeHref('/agents'), '/agents'); assert.equal(safeHref('//evil.com'), undefined);
  assert.equal(safeHref('java\tscript:alert(1)'), undefined); assert.equal(safeHref('jav\nascript:alert(1)'), undefined);
  assert.equal(safeHref('/\t/evil.com'), undefined); assert.equal(safeHref('\x01https://x.y'), undefined);
  assert.equal(safeHref('https://x.y/z'), 'https://x.y/z'); assert.equal(safeHref('ftp://x'), undefined);
  const now = Date.parse('2026-12-08T12:00:00Z');
  const b = bucketHistory([{ status: 'IDLE', created_at: '2026-12-08T11:30:00Z' }, { status: 'RUNNING', created_at: '2026-12-07T00:00:00Z' }], now);
  assert.equal(b.length, 24); assert.equal(b[23], 'IDLE'); assert.equal(b[0], 'RUNNING');
});

test('infra checks from YAML and GREMLYTE_INFRA', () => {
  const cfg = parseConfig('connectors: []\ninfra:\n  - { name: Publisher, url: "http://publisher.test/health" }\n', {});
  assert.deepEqual(cfg.infra, [{ name: 'Publisher', url: 'http://publisher.test/health' }]);
  assert.throws(() => parseConfig('connectors: []\ninfra:\n  - { name: X, url: "file:///etc/passwd" }\n', {}), /http\(s\) URL/);
  assert.throws(() => parseConfig('connectors: []\ninfra: nope\n', {}), /infra must be a list/);
  const env = synthesizeConfig({ GREMLYTE_INFRA: 'Publisher=http://publisher.test/health, bad, Ftp=ftp://x' });
  assert.deepEqual(env.infra, [{ name: 'Publisher', url: 'http://publisher.test/health' }]);
  assert.equal(env.notices.filter(n => n.startsWith('GREMLYTE_INFRA')).length, 2);
  assert.deepEqual(synthesizeConfig({}).infra, []);
});
