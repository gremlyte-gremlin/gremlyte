// Connector config: YAML from GREMLYTE_CONFIG (MC_CONFIG as fallback, default ./gremlyte.config.yaml)
// if that file exists, else synthesized from env vars. UI-managed rows are merged at runtime. Validation is hand-rolled; see docs/connectors.md section 3.
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { getDb } from '../db.ts';
import { decryptSecrets } from '../connector-secrets.ts';
import { outboundUrl } from '../outbound.ts';
import { DEFAULT_INGEST_KINDS, INGEST_KINDS as INGEST_ACCEPTS } from './ingest.ts';

const REMOVED_KINDS = new Set(['openclaw', 'paperclip', 'redis-alerts']);
export { INGEST_ACCEPTS };
export type Color = 1 | 2 | 3 | 4 | 5 | 6;

export type Origin = 'file' | 'env' | 'ui';
export interface ConnectorConfig {
  origin?: Origin;
  id: string; kind: string; team?: string; color?: Color; capabilities?: string[];
  [k: string]: unknown;
}
export interface DecideTemplate { method: 'POST' | 'PUT' | 'PATCH'; url: string; bearer?: string; body?: Record<string, string>; timeoutMs?: number }
export interface IngestConfig extends ConnectorConfig {
  token?: string; accepts: (typeof INGEST_ACCEPTS)[number][];
  approvals?: { defaultSideEffect?: 'none' | 'external' | 'irreversible'; confirmText?: string; decide?: DecideTemplate; requireDecide?: boolean; decideNotice?: string };
}
/** A service shown on the Infra page: up = the URL answers below 400 within 5s. */
export interface InfraCheck { id?: string; name: string; url: string; origin?: Origin }
export interface AppConfig {
  version: 1; tenant: string; staleAfterMin: number;
  connectors: ConnectorConfig[];
  infra: InfraCheck[];
  /** Human-readable notes about skipped configuration entries. */
  notices: string[];
}

export class ConfigError extends Error {
  constructor(message: string) { super(message); this.name = 'ConfigError'; }
}

type Env = Record<string, string | undefined>;
const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** Replace ${VAR} / ${VAR:-default} in every string of `value`. An unset (or empty) var with no default throws, naming `owner`. */
export function substitute(value: unknown, env: Env, owner: string, path = ''): unknown {
  if (typeof value === 'string') {
    return value.replace(VAR, (_m, name: string, dflt?: string) => {
      const v = env[name];
      if (v !== undefined && v !== '') return v;
      if (dflt !== undefined) return dflt;
      throw new ConfigError(`${owner}: ${path || 'value'} references env var ${name}, which is not set`);
    });
  }
  if (Array.isArray(value)) return value.map((v, i) => substitute(v, env, owner, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, env, owner, path ? `${path}.${k}` : k)]));
  }
  return value;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => typeof v === 'string' && v.trim() !== '';

function color(v: unknown, owner: string): Color | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 6) throw new ConfigError(`${owner}: color must be an integer 1-6`);
  return v as Color;
}
function url(v: unknown, owner: string, field: string): string {
  try {
    const u = new URL(String(v));
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin + u.pathname.replace(/\/+$/, '');
  } catch { /* fall through */ }
  throw new ConfigError(`${owner}: ${field} must be an http(s) URL`);
}

function infraCheck(name: unknown, target: unknown, owner: string): InfraCheck {
  if (!str(name) || (name as string).trim().length > 40) throw new ConfigError(`${owner}: needs a name of up to 40 characters`);
  return { name: (name as string).trim(), url: url(target, owner, 'url') };
}

/** GREMLYTE_INFRA="Worker=https://worker.example/health". Bad entries become notices. */
function infraFromEnv(v: string | undefined, notices: string[]): InfraCheck[] {
  return (v ?? '').split(',').map(s => s.trim()).filter(Boolean).flatMap(entry => {
    const at = entry.indexOf('=');
    try { return [infraCheck(entry.slice(0, at), entry.slice(at + 1), 'GREMLYTE_INFRA')]; }
    catch { notices.push(`GREMLYTE_INFRA: skipped "${entry.slice(0, Math.max(0, at))}" (expected Name=http(s)://url)`); return []; }
  });
}

export function validateConnector(raw: unknown, index: number): ConnectorConfig {
  if (!isObj(raw)) throw new ConfigError(`connectors[${index}]: must be a mapping`);
  const id = raw.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) throw new ConfigError(`connectors[${index}]: id must match [A-Za-z0-9_-]{1,64}`);
  const owner = `connector "${id}"`;
  if (raw.kind !== 'ingest') throw new ConfigError(`${owner}: kind must be "ingest"`);
  if (raw.team !== undefined && !str(raw.team)) throw new ConfigError(`${owner}: team must be a non-empty string`);
  if (raw.capabilities !== undefined && !(Array.isArray(raw.capabilities) && raw.capabilities.every(c => typeof c === 'string'))) {
    throw new ConfigError(`${owner}: capabilities must be a list of strings`);
  }
  const base = { ...raw, id, kind: raw.kind, color: color(raw.color, owner) } as ConnectorConfig;

  if (raw.token !== undefined && typeof raw.token !== 'string') throw new ConfigError(`${owner}: token must be a string`);
  const accepts = raw.accepts ?? [...DEFAULT_INGEST_KINDS];
  if (!Array.isArray(accepts) || !accepts.length || !accepts.every(a => (INGEST_ACCEPTS as readonly string[]).includes(a))) {
    throw new ConfigError(`${owner}: accepts must be a list of ${INGEST_ACCEPTS.join(', ')}`);
  }
  base.accepts = accepts;
  if (raw.approvals !== undefined) {
    const a = raw.approvals;
    if (!isObj(a)) throw new ConfigError(`${owner}: approvals must be a mapping`);
    if (a.defaultSideEffect !== undefined && !['none', 'external', 'irreversible'].includes(a.defaultSideEffect as string)) throw new ConfigError(`${owner}: approvals.defaultSideEffect must be none, external or irreversible`);
    if (a.decide !== undefined) {
      const d = a.decide;
      if (!isObj(d)) throw new ConfigError(`${owner}: approvals.decide must be a mapping`);
      if (d.method !== undefined && !['POST', 'PUT', 'PATCH'].includes(d.method as string)) throw new ConfigError(`${owner}: approvals.decide.method must be POST, PUT or PATCH`);
      // Decide URLs come from config only (never from payloads): validate the template with placeholders filled.
      url(String(d.url).replace(/\{(id|action)\}/g, 'x'), owner, 'approvals.decide.url');
      if (d.body !== undefined && !(isObj(d.body) && Object.values(d.body).every(v => typeof v === 'string'))) throw new ConfigError(`${owner}: approvals.decide.body must map names to strings`);
      if (d.timeoutMs !== undefined && !(typeof d.timeoutMs === 'number' && d.timeoutMs > 0 && d.timeoutMs <= 600_000)) throw new ConfigError(`${owner}: approvals.decide.timeoutMs must be 1-600000`);
    }
  }
  return base;
}

export function parseConfig(text: string, env: Env = process.env): AppConfig {
  let doc: unknown;
  try { doc = parse(text); } catch { throw new ConfigError('config file is not valid YAML'); }
  if (!isObj(doc)) throw new ConfigError('config file must be a mapping');
  const { connectors: rawConnectors, ...rest } = doc;
  const top = substitute(rest, env, 'config') as Record<string, unknown>;
  if (top.version !== undefined && top.version !== 1) throw new ConfigError('config: version must be 1');
  if (!Array.isArray(rawConnectors)) throw new ConfigError('config: connectors must be a list');

  const seen = new Set<string>();
  const notices: string[] = [];
  const connectors = rawConnectors.flatMap((c, i) => {
    const owner = isObj(c) && typeof c.id === 'string' ? `connector ${JSON.stringify(c.id)}` : `connectors[${i}]`;
    const kind = isObj(c) ? substitute(c.kind, env, owner, 'kind') : undefined;
    if (typeof kind === 'string' && REMOVED_KINDS.has(kind)) {
      notices.push(`${owner}: removed kind "${kind}" skipped (YAML)`);
      return [];
    }
    const v = validateConnector(substitute(c, env, owner), i);
    if (seen.has(v.id)) throw new ConfigError(`duplicate connector id "${v.id}"`);
    seen.add(v.id);
    return [v];
  });
  const tokens = new Set<string>();
  for (const c of connectors) {
    if (c.kind !== 'ingest' || typeof c.token !== 'string' || !c.token) continue;
    if (tokens.has(c.token)) throw new ConfigError(`connector "${c.id}": its ingest token is already used by another connector`);
    tokens.add(c.token);
  }

  const stale = top.staleAfterMin ?? 15;
  if (typeof stale !== 'number' || !(stale > 0)) throw new ConfigError('config: staleAfterMin must be a positive number');
  if (top.tenant !== undefined && !(typeof top.tenant === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(top.tenant))) throw new ConfigError('config: tenant must match [A-Za-z0-9_-]{1,64}');
  if (top.infra !== undefined && !Array.isArray(top.infra)) throw new ConfigError('config: infra must be a list');
  const infra = ((top.infra ?? []) as unknown[]).map((s, i) => infraCheck(isObj(s) ? s.name : undefined, isObj(s) ? s.url : undefined, `infra[${i}]`));
  return {
    version: 1, tenant: (top.tenant as string | undefined) ?? 'self', staleAfterMin: stale, connectors, infra, notices,
  };
}

/** Without a config file, only infrastructure checks come from env. */
export function synthesizeConfig(env: Env = process.env): AppConfig {
  const notices: string[] = [];
  return { version: 1, tenant: 'self', staleAfterMin: 15, connectors: [], infra: infraFromEnv(env.GREMLYTE_INFRA, notices), notices };
}

export const DEFAULT_CONFIG_FILE = 'gremlyte.config.yaml';

export function loadConfig(env: Env = process.env): AppConfig {
  const path = env.GREMLYTE_CONFIG?.trim() || env.MC_CONFIG?.trim() || DEFAULT_CONFIG_FILE;
  const fromFile = existsSync(/* turbopackIgnore: true */ path);
  const cfg = fromFile ? parseConfig(readFileSync(/* turbopackIgnore: true */ path, 'utf8'), env) : synthesizeConfig(env);
  const origin: Origin = fromFile ? 'file' : 'env';
  const infra: InfraCheck[] = cfg.infra.map(s => ({ ...s, origin }));
  if (fromFile) infra.push(...infraFromEnv(env.GREMLYTE_INFRA, cfg.notices).map(s => ({ ...s, origin: 'env' as const })));
  return withLegacyConnector({
    ...cfg, connectors: cfg.connectors.map(c => ({ ...c, origin })),
    infra: infra.filter((s, i) => infra.findIndex(other => sameName(other.name, s.name)) === i),
  }, env);
}

/**
 * DASH_INGEST_TOKEN posts land under source `legacy` (see resolveIngestToken). Without a connector of that id
 * the hub never lists those rows, so add a token-less one (the env token still authenticates).
 */
export function withLegacyConnector(cfg: AppConfig, env: Env = process.env): AppConfig {
  if (!env.DASH_INGEST_TOKEN?.trim() || cfg.connectors.some(c => c.id === 'legacy')) return cfg;
  return { ...cfg, connectors: [...cfg.connectors, { id: 'legacy', kind: 'ingest', origin: 'env', team: 'Legacy', accepts: [...DEFAULT_INGEST_KINDS] } satisfies IngestConfig] };
}

export type ConnectorRow = {
  id: string; kind: string; config_json: string; secrets_enc: string | null;
};

export function decodeConnector(row: ConnectorRow): ConnectorConfig {
  if (row.kind !== 'ingest') throw new ConfigError(`connector ${JSON.stringify(row.id)}: kind must be "ingest"`);
  const raw = JSON.parse(row.config_json);
  const secrets = row.secrets_enc ? decryptSecrets(row.id, row.secrets_enc) : {};
  const decide = raw.approvals?.decide;
  if (decide) outboundUrl(String(decide.url).replace(/\{(id|action)\}/g, 'example'));
  return validateConnector({
    ...raw, id: row.id, kind: row.kind, origin: 'ui', token: secrets.token,
    ...(decide && { approvals: { ...raw.approvals, decide: { ...decide, bearer: secrets.bearer } } }),
  }, 0);
}

export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function mergeConfig(base: AppConfig, connectors: ConnectorRow[], infra: Required<Pick<InfraCheck, 'id' | 'name' | 'url'>>[]): AppConfig {
  const merged = { ...base, connectors: [...base.connectors], infra: [...base.infra], notices: [...base.notices] };
  for (const row of connectors) {
    if (REMOVED_KINDS.has(row.kind)) {
      merged.notices.push(`connector ${JSON.stringify(row.id)}: removed kind "${row.kind}" skipped (SQLite)`);
      continue;
    }
    if (merged.connectors.some(c => sameName(c.id, row.id))) throw new ConfigError(`Connector ID "${row.id}" already exists.`);
    const cfg = decodeConnector(row);
    if (cfg.kind === 'ingest' && (!cfg.token || merged.connectors.some(c => c.kind === 'ingest' && c.token === cfg.token))) {
      throw new ConfigError(`Connector "${row.id}" has a missing or duplicate ingest token.`);
    }
    merged.connectors.push(cfg);
  }
  for (const check of infra) {
    if (merged.infra.some(s => sameName(s.name, check.name))) throw new ConfigError(`Infra service "${check.name}" already exists.`);
    merged.infra.push({ ...infraCheck(check.name, check.url, 'Infra service'), id: check.id, url: outboundUrl(check.url).href, origin: 'ui' });
  }
  return merged;
}

const g = globalThis as typeof globalThis & { gremlyteConfig?: AppConfig; gremlyteHub?: unknown };
export function getConfig(): AppConfig {
  if (g.gremlyteConfig) return g.gremlyteConfig;
  const db = getDb();
  const config = mergeConfig(
    loadConfig(),
    db.prepare('SELECT id, kind, config_json, secrets_enc FROM connectors ORDER BY id').all() as ConnectorRow[],
    db.prepare('SELECT id, name, url FROM infra_checks ORDER BY name').all() as { id: string; name: string; url: string }[],
  );
  for (const notice of config.notices) console.warn(`[config] ${notice}`);
  return (g.gremlyteConfig = config);
}

export function reloadConfig(): void {
  delete g.gremlyteConfig;
  delete g.gremlyteHub;
}
