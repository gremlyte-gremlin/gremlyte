import { randomBytes, randomUUID } from 'node:crypto';
import { decryptSecrets, encryptSecrets, type Secrets } from './connector-secrets.ts';
import { ConfigError, getConfig, INGEST_ACCEPTS, reloadConfig, sameName, validateConnector, type ConnectorConfig, type ConnectorRow, type IngestConfig } from './connectors/config.ts';
import { getDb } from './db.ts';
import { outboundUrl } from './outbound.ts';

import { PRESETS } from './source-options.ts';

function field(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new ConfigError(`Enter ${label} (up to ${max} characters).`);
  return value.trim();
}

function secret(value: unknown, label: string, previous?: string, required = true): string | undefined {
  const text = field(value, label, 4096, false);
  if (text && !/^[\x21-\x7E]+$/.test(text)) throw new ConfigError(`${label} must be a single token without spaces.`);
  const result = text || previous;
  if (required && !result) throw new ConfigError(`Enter ${label}.`);
  return result;
}

function callbackTimeoutMs(raw: unknown): number {
  if (raw === undefined) return 5000;
  const seconds = typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : raw;
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 5 || seconds > 300) {
    throw new ConfigError('Enter a callback timeout from 5 to 300 seconds.');
  }
  return seconds * 1000;
}

function checkedUrl(raw: string): URL {
  try { return outboundUrl(raw); } catch (error) { throw new ConfigError((error as Error).message); }
}

export function sourceView(c: ConnectorConfig) {
  const ingest = c as IngestConfig;
  // Explicit allowlist: never return the runtime config or its nested credentials.
  return {
    id: c.id, kind: c.kind, origin: c.origin, name: typeof c.name === 'string' ? c.name : c.id,
    team: typeof c.team === 'string' ? c.team : undefined, color: c.color,
    preset: typeof c.preset === 'string' ? c.preset : undefined, accepts: ingest.accepts,
    baseUrl: c.origin === 'ui' && typeof c.baseUrl === 'string' ? c.baseUrl : undefined,
    agentCount: Array.isArray(c.agents) ? c.agents.length : 0,
    companyCount: Array.isArray(c.companies) ? c.companies.length : 0,
    agents: c.origin === 'ui' && Array.isArray(c.agents) ? c.agents.map(a => ({ key: String(a.key), name: String(a.name) })) : undefined,
    companies: c.origin === 'ui' && Array.isArray(c.companies) ? c.companies.map(company => String(company.id)) : undefined,
    redisKey: typeof c.redisKey === 'string' ? c.redisKey : undefined,
    callbackUrl: c.origin === 'ui' ? ingest.approvals?.decide?.url : undefined,
    callbackTimeoutSeconds: c.origin === 'ui' && ingest.approvals?.decide ? (ingest.approvals.decide.timeoutMs ?? 5000) / 1000 : undefined,
    hasBearer: !!ingest.approvals?.decide?.bearer,
    hasToken: Boolean(c.token) || (Array.isArray(c.companies) && c.companies.some(company => Boolean(company.token))),
  };
}
export type SourceView = ReturnType<typeof sourceView>;

function getRow(id: string): ConnectorRow {
  const row = getDb().prepare('SELECT id, kind, config_json, secrets_enc FROM connectors WHERE id = ?').get(id) as ConnectorRow | undefined;
  if (!row) throw new ConfigError('Editable source not found.');
  return row;
}

function parseSource(input: Record<string, unknown>, prior?: ConnectorRow) {
  const kind = prior?.kind ?? input.kind;
  const name = field(input.name, 'a source name', 64);
  const id = prior?.id ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id) throw new ConfigError('Use letters or digits in the source name.');
  const old = prior?.secrets_enc ? decryptSecrets(id, prior.secrets_enc) : {};
  const settings: Record<string, unknown> = { name };
  const secrets: Secrets = {};
  if (kind === 'ingest') {
    const preset = input.preset ?? 'Custom';
    if (!PRESETS.some(p => p === preset)) throw new ConfigError('Choose a push preset.');
    settings.preset = preset;
    settings.team = field(input.team, 'a team name', 64, false) || name;
    if (input.color !== undefined && input.color !== '') {
      if (!['number', 'string'].includes(typeof input.color) || !/^[1-6]$/.test(String(input.color))) throw new ConfigError('Choose a color from 1 to 6.');
      settings.color = Number(input.color);
    }
    const accepts = input.accepts ?? INGEST_ACCEPTS.filter(a => input[a] === 'on');
    if (!Array.isArray(accepts) || accepts.length > INGEST_ACCEPTS.length || new Set(accepts).size !== accepts.length) throw new ConfigError('Choose which payloads to accept.');
    settings.accepts = accepts;
    secrets.token = old.token ?? randomBytes(32).toString('base64url');
    const callback = field(input.callbackUrl, 'an approval callback URL', 2048, false);
    const timeoutMs = callbackTimeoutMs(input.callbackTimeoutSeconds);
    if (callback) {
      if (!accepts.includes('approvals')) throw new ConfigError('Enable approval ingest to configure a callback.');
      const full = checkedUrl(callback.replace(/\{(id|action)\}/g, 'example'));
      const authority = /^https?:\/\/([^/?#]+)/i.exec(callback)?.[1];
      if (!authority || /[{}\\]/.test(authority) || full.search || full.hash) {
        throw new ConfigError('Use a literal callback host, with placeholders only in the path and no query.');
      }
      secrets.bearer = input.clearBearer === 'on' ? undefined : secret(input.callbackBearer, 'a callback bearer', old.bearer, false);
      settings.approvals = { defaultSideEffect: 'external', decide: {
        method: 'POST', url: callback, body: { id: '{id}', action: '{action}', reason: '{reason}' }, timeoutMs,
      } };
    }
  } else if (kind === 'openclaw' || kind === 'paperclip') {
    const base = checkedUrl(field(input.baseUrl, 'a base URL', 2048));
    if (base.search) throw new ConfigError('A base URL cannot contain a query string.');
    settings.baseUrl = base.href;
    secrets.token = secret(input.token, kind === 'openclaw' ? 'a gateway token' : 'an API key', old.token);
    if (kind === 'openclaw') {
      const lines = field(input.agents, 'agents in key=name format', 4096).split(/\r?\n/).filter(line => line.trim());
      if (lines.length > 50) throw new ConfigError('Enter at most 50 agents.');
      settings.agents = lines.map(line => {
        const [key, ...name] = line.split('=');
        return { key: key.trim(), name: field(name.join('='), 'each agent name', 100) };
      });
    } else {
      const ids = [...new Set(field(input.companies, 'company UUIDs', 4096).split(/[\s,]+/).map(id => id.toLowerCase()).filter(Boolean))];
      if (ids.length > 25 || ids.some(id => !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id))) throw new ConfigError('Enter up to 25 valid company UUIDs.');
      settings.companies = ids.map(id => ({ id }));
    }
  } else if (kind === 'redis-alerts') {
    settings.redisKey = field(input.redisKey, 'a Redis list key', 128);
  }
  const cfg = validateConnector({ ...settings, id, kind }, 0);
  return { id, kind: cfg.kind, settings, secrets };
}

export function saveSource(input: Record<string, unknown>, id?: string) {
  const prior = id ? getRow(id) : undefined;
  const cfg = parseSource(input, prior);
  if (!prior && (cfg.id === 'legacy' || getConfig().connectors.some(c => sameName(c.id, cfg.id)))) {
    throw new ConfigError(`Connector ID "${cfg.id}" is reserved or already exists.`);
  }
  const data = JSON.stringify(cfg.settings);
  const encrypted = Object.values(cfg.secrets).some(Boolean) ? encryptSecrets(cfg.id, cfg.secrets) : null;
  const now = new Date().toISOString();
  const db = getDb();
  if (prior) db.prepare('UPDATE connectors SET config_json = ?, secrets_enc = ?, updated_at = ? WHERE id = ?').run(data, encrypted, now, cfg.id);
  else db.prepare('INSERT INTO connectors (id, kind, config_json, secrets_enc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cfg.id, cfg.kind, data, encrypted, now, now);
  reloadConfig();
  return { id: cfg.id, kind: cfg.kind, token: !prior && cfg.kind === 'ingest' ? cfg.secrets.token : undefined };
}

export function rotateToken(id: string): string {
  const row = getRow(id);
  if (row.kind !== 'ingest') throw new ConfigError('Only push sources have a generated token.');
  const old = row.secrets_enc ? decryptSecrets(id, row.secrets_enc) : {};
  const token = randomBytes(32).toString('base64url');
  getDb().prepare('UPDATE connectors SET secrets_enc = ?, updated_at = ? WHERE id = ?')
    .run(encryptSecrets(id, { ...old, token }), new Date().toISOString(), id);
  reloadConfig();
  return token;
}

export function deleteSource(id: string): void {
  if (!getDb().prepare('DELETE FROM connectors WHERE id = ?').run(id).changes) throw new ConfigError('Editable source not found.');
  reloadConfig();
}

export function saveInfra(input: Record<string, unknown>, id?: string): string {
  const name = field(input.name, 'a service name', 40);
  const url = checkedUrl(field(input.url, 'a service URL', 2048)).href;
  if (getConfig().infra.some(check => (!id || check.id !== id) && sameName(check.name, name)) ||
      ['redis', 'openclaw', 'ollama'].some(builtIn => sameName(builtIn, name))) throw new ConfigError('A service with that name already exists.');
  const db = getDb();
  if (id) {
    if (!db.prepare('UPDATE infra_checks SET name = ?, url = ? WHERE id = ?').run(name, url, id).changes) throw new ConfigError('Editable service not found.');
  } else {
    id = randomUUID();
    db.prepare('INSERT INTO infra_checks (id, name, url, created_at) VALUES (?, ?, ?, ?)').run(id, name, url, new Date().toISOString());
  }
  reloadConfig();
  return id;
}

export function deleteInfra(id: string): void {
  if (!getDb().prepare('DELETE FROM infra_checks WHERE id = ?').run(id).changes) throw new ConfigError('Editable service not found.');
  reloadConfig();
}
