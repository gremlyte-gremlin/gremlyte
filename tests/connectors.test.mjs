import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, parseConfig, synthesizeConfig, ConfigError } from '../lib/connectors/config.ts';
import { finalizeAgent, bucketHistory, safeHref } from '../lib/connectors/merge.ts';
import { openclaw } from '../lib/connectors/builtin/openclaw.ts';

const UUID = '11111111-2222-3333-4444-555555555555';

test('env synthesis: no guessed hosts; connectors appear only when their env is set', () => {
  const none = synthesizeConfig({});
  assert.deepEqual(none.connectors, [], 'nothing is on by default');
  assert.deepEqual(synthesizeConfig({ GREMLYTE_ALERTS_KEY: 'alerts:x' }).connectors.map(c => c.id), ['alerts']);
  assert.ok(none.notices.some(n => /OPENCLAW_BASE_URL/.test(n)));
  const c = synthesizeConfig({ OPENCLAW_BASE_URL: 'https://gw:1/', OPENCLAW_GATEWAY_TOKEN: 't', OPENCLAW_AGENTS: 'alpha, bravo,bad key', PAPERCLIP_BASE_URL: 'https://pc:2', PAPERCLIP_COMPANY_IDS: `${UUID.toUpperCase()}, ${UUID}`, PAPERCLIP_API_KEY: ' k ' });
  assert.equal(c.connectors[0].agents.some(a => a.key === 'arr'), false);
  assert.deepEqual(c.connectors[0].agents.map(a => a.key), ['alpha', 'bravo']);
  assert.deepEqual(synthesizeConfig({ OPENCLAW_BASE_URL: 'https://gw:1' }).connectors[0].agents, [], 'no built-in roster');
  assert.equal(c.connectors[0].baseUrl, 'https://gw:1');
  assert.equal(c.connectors[1].token, 'k');
  assert.deepEqual(c.connectors[1].companies.map(x => x.id), [UUID]);
  const noUrl = synthesizeConfig({ PAPERCLIP_COMPANY_IDS: UUID });
  assert.equal(noUrl.connectors.some(x => x.id === 'paperclip'), false);
  assert.ok(noUrl.notices.some(n => /PAPERCLIP_BASE_URL/.test(n)));
});

test('loadConfig reads GREMLYTE_CONFIG (or MC_CONFIG) when the file exists, else synthesizes', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'mc-')), 'c.yaml');
  writeFileSync(f, 'version: 1\nstaleAfterMin: 5\nconnectors:\n  - id: oc\n    kind: openclaw\n    baseUrl: ${GW}\n    agents:\n      - { key: a, name: A }\n');
  const cfg = loadConfig({ MC_CONFIG: f, GW: 'https://gw.example:18789' });
  assert.equal(cfg.staleAfterMin, 5);
  assert.equal(cfg.connectors[0].baseUrl, 'https://gw.example:18789');
  assert.equal(loadConfig({ GREMLYTE_CONFIG: f, GW: 'https://x:1' }).connectors[0].baseUrl, 'https://x:1');
  assert.deepEqual(loadConfig({ MC_CONFIG: f + '.missing' }).connectors, []);
});

test('${VAR} and ${VAR:-default} substitution; missing var names the connector', () => {
  const y = (url) => `connectors:\n  - id: gw\n    kind: openclaw\n    baseUrl: ${url}\n    token: \${TOK:-fallback}\n    agents: []\n`;
  const ok = parseConfig(y('${H}'), { H: 'http://h:1' });
  assert.equal(ok.connectors[0].baseUrl, 'http://h:1');
  assert.equal(ok.connectors[0].token, 'fallback');
  assert.equal(parseConfig(y('${H}'), { H: 'http://h:1', TOK: 'x' }).connectors[0].token, 'x');
  assert.throws(() => parseConfig(y('${H}'), {}), e => e instanceof ConfigError && /connector "gw"/.test(e.message) && /\bH\b/.test(e.message));
  assert.throws(() => parseConfig(y('${H}'), { H: '' }), /connector "gw"/);
});

test('validation rejects bad ids, kinds, colors, duplicates', () => {
  const base = (c) => `connectors:\n  - ${c}\n`;
  assert.throws(() => parseConfig(base('{ id: "a b", kind: ingest }'), {}), /id must match/);
  assert.throws(() => parseConfig(base('{ id: a, kind: nope }'), {}), /kind must be one of/);
  assert.throws(() => parseConfig(base('{ id: a, kind: ingest, color: 9 }'), {}), /color/);
  assert.throws(() => parseConfig('connectors:\n  - { id: a, kind: ingest }\n  - { id: a, kind: ingest }\n', {}), /duplicate/);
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

test('OpenClaw links round-trip the full roster ID without changing legacy history keys', async () => {
  const cfg = { id: 'gateway', agents: [{ key: 'worker-2', name: 'Worker' }] };
  const [row] = await openclaw(cfg, { stateStore: { get: async () => null } }).capabilities.agents.list();
  const agent = finalizeAgent(row, 15);
  assert.equal(agent.href, '/agents?agent=gateway%3Aworker-2');
  assert.equal(new URLSearchParams(agent.href.split('?')[1]).get('agent'), agent.id);
  assert.equal(agent.historyKey, 'worker-2');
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
