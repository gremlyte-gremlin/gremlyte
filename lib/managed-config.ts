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
    callbackUrl: c.origin === 'ui' ? ingest.approvals?.decide?.url : undefined,
    callbackTimeoutSeconds: c.origin === 'ui' && ingest.approvals?.decide ? (ingest.approvals.decide.timeoutMs ?? 5000) / 1000 : undefined,
    hasBearer: !!ingest.approvals?.decide?.bearer,
  };
}
export type SourceView = ReturnType<typeof sourceView>;

function getRow(id: string): ConnectorRow {
  const row = getDb().prepare('SELECT id, kind, config_json, secrets_enc FROM connectors WHERE id = ?').get(id) as ConnectorRow | undefined;
  if (row?.kind !== 'ingest') throw new ConfigError('Editable source not found.');
  return row;
}

/** Accents are folded; a name in another script gets a generated ID. Empty when there are no letters or digits. */
function slug(name: string): string {
  const id = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return id || (/[\p{L}\p{N}]/u.test(name) ? `agent-${randomBytes(4).toString('hex')}` : '');
}

function parseSource(input: Record<string, unknown>, prior?: ConnectorRow) {
  const kind = prior?.kind ?? input.kind;
  const name = field(input.name, 'a source name', 64);
  const id = prior?.id ?? slug(name);
  if (!id) throw new ConfigError('Use letters or digits in the source name.');
  const old = prior?.secrets_enc ? decryptSecrets(id, prior.secrets_enc) : {};
  const settings: Record<string, unknown> = { name };
  const secrets: Secrets = {};
  if (kind === 'ingest') {
    const preset = input.preset ?? 'Custom';
    if (!PRESETS.some(p => p === preset)) throw new ConfigError('Choose a push preset.');
    settings.preset = preset;
    settings.team = field(input.team, 'a group name', 64, false) || undefined;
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
  }
  const cfg = validateConnector({ ...settings, id, kind }, 0);
  return { id, kind: cfg.kind, settings, secrets };
}

export function saveSource(input: Record<string, unknown>, id?: string) {
  const prior = id ? getRow(id) : undefined;
  const cfg = parseSource(input, prior);
  const db = getDb();
  if (!prior && (cfg.id === 'legacy' || getConfig().connectors.some(c => sameName(c.id, cfg.id)) ||
      db.prepare('SELECT 1 FROM connectors WHERE id = ? COLLATE NOCASE').get(cfg.id))) {
    throw new ConfigError(`The name "${cfg.settings.name}" is already in use. Choose another.`);
  }
  const data = JSON.stringify(cfg.settings);
  const encrypted = Object.values(cfg.secrets).some(Boolean) ? encryptSecrets(cfg.id, cfg.secrets) : null;
  const now = new Date().toISOString();
  if (prior) db.prepare('UPDATE connectors SET config_json = ?, secrets_enc = ?, updated_at = ? WHERE id = ?').run(data, encrypted, now, cfg.id);
  else db.prepare('INSERT INTO connectors (id, kind, config_json, secrets_enc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cfg.id, cfg.kind, data, encrypted, now, now);
  reloadConfig();
  return { id: cfg.id, kind: cfg.kind, issuedAt: now, token: !prior && cfg.kind === 'ingest' ? cfg.secrets.token : undefined };
}

export function rotateToken(id: string): string {
  const row = getRow(id);
  const old = row.secrets_enc ? decryptSecrets(id, row.secrets_enc) : {};
  const token = randomBytes(32).toString('base64url');
  getDb().prepare('UPDATE connectors SET secrets_enc = ?, updated_at = ? WHERE id = ?')
    .run(encryptSecrets(id, { ...old, token }), new Date().toISOString(), id);
  reloadConfig();
  return token;
}

export function deleteSource(id: string): void {
  if (!getDb().prepare("DELETE FROM connectors WHERE id = ? AND kind = 'ingest'").run(id).changes) throw new ConfigError('Editable source not found.');
  // Or a new agent with the same name would inherit the old one's status.
  getDb().prepare('DELETE FROM ingest_agents WHERE tenant_id = ? AND source = ?').run(getConfig().tenant, id);
  reloadConfig();
}

export function saveInfra(input: Record<string, unknown>, id?: string): string {
  const name = field(input.name, 'a service name', 40);
  const url = checkedUrl(field(input.url, 'a service URL', 2048)).href;
  if (getConfig().infra.some(check => (!id || check.id !== id) && sameName(check.name, name)) ||
      ['redis', 'ollama'].some(builtIn => sameName(builtIn, name))) throw new ConfigError('A service with that name already exists.');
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
