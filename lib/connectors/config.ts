// Connector config: YAML from GREMLYTE_CONFIG (MC_CONFIG as fallback, default ./gremlyte.config.yaml)
// if that file exists, else synthesized from env vars. UI-managed rows are merged at runtime. Validation is hand-rolled; see docs/connectors.md section 3.
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { getDb } from '../db.ts';
import { decryptSecrets } from '../connector-secrets.ts';
import { outboundUrl } from '../outbound.ts';
import { DEFAULT_INGEST_KINDS, INGEST_KINDS as INGEST_ACCEPTS } from './ingest.ts';

export const KINDS = ['openclaw', 'paperclip', 'redis-alerts', 'ingest'] as const;
export { INGEST_ACCEPTS };
export type Color = 1 | 2 | 3 | 4 | 5 | 6;

export interface OpenClawAgentCfg { key: string; name: string; role?: string; tag?: string; emoji?: string; accent?: string }
export type Origin = 'file' | 'env' | 'ui';
export interface ConnectorConfig {
  origin?: Origin;
  id: string; kind: string; team?: string; color?: Color; capabilities?: string[];
  [k: string]: unknown;
}
export interface OpenClawConfig extends ConnectorConfig {
  baseUrl: string; token?: string; statusSource?: string; agents: OpenClawAgentCfg[];
}
export interface PaperclipCompanyCfg { id: string; team?: string; color?: Color; token?: string }
export interface PaperclipConfig extends ConnectorConfig {
  baseUrl: string; token?: string; companies: PaperclipCompanyCfg[];
}
export interface DecideTemplate { method: 'POST' | 'PUT' | 'PATCH'; url: string; bearer?: string; body?: Record<string, string>; timeoutMs?: number }
export interface IngestConfig extends ConnectorConfig {
  token?: string; accepts: (typeof INGEST_ACCEPTS)[number][];
  approvals?: { defaultSideEffect?: 'none' | 'external' | 'irreversible'; confirmText?: string; decide?: DecideTemplate; requireDecide?: boolean; decideNotice?: string };
}
export interface RedisAlertsConfig extends ConnectorConfig { redisKey: string }
/** A service shown on the Infra page: up = the URL answers below 400 within 5s. */
export interface InfraCheck { id?: string; name: string; url: string; origin?: Origin }
export interface AppConfig {
  version: 1; tenant: string; staleAfterMin: number;
  connectors: ConnectorConfig[];
  infra: InfraCheck[];
  /** Human-readable notes about connectors that were left out because their settings are missing. */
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
  if (typeof raw.kind !== 'string' || !(KINDS as readonly string[]).includes(raw.kind)) {
    throw new ConfigError(`${owner}: kind must be one of ${KINDS.join(', ')}`);
  }
  if (raw.team !== undefined && !str(raw.team)) throw new ConfigError(`${owner}: team must be a non-empty string`);
  if (raw.capabilities !== undefined && !(Array.isArray(raw.capabilities) && raw.capabilities.every(c => typeof c === 'string'))) {
    throw new ConfigError(`${owner}: capabilities must be a list of strings`);
  }
  const base = { ...raw, id, kind: raw.kind, color: color(raw.color, owner) } as ConnectorConfig;

  if (raw.kind === 'openclaw') {
    base.baseUrl = url(raw.baseUrl, owner, 'baseUrl');
    if (raw.token !== undefined && typeof raw.token !== 'string') throw new ConfigError(`${owner}: token must be a string`);
    if (!Array.isArray(raw.agents)) throw new ConfigError(`${owner}: agents must be a list`);
    const keys = new Set<string>();
    base.agents = raw.agents.map((a, i): OpenClawAgentCfg => {
      if (!isObj(a) || typeof a.key !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(a.key) || !str(a.name)) {
        throw new ConfigError(`${owner}: agents[${i}] needs a key ([A-Za-z0-9_-]) and a name`);
      }
      if (keys.has(a.key)) throw new ConfigError(`${owner}: duplicate agent key "${a.key}"`);
      keys.add(a.key);
      const opt = (f: string) => (typeof a[f] === 'string' ? (a[f] as string) : undefined);
      return { key: a.key, name: a.name as string, role: opt('role'), tag: opt('tag')?.slice(0, 12), emoji: opt('emoji'), accent: opt('accent') };
    });
  } else if (raw.kind === 'paperclip') {
    base.baseUrl = url(raw.baseUrl, owner, 'baseUrl');
    if (raw.token !== undefined && typeof raw.token !== 'string') throw new ConfigError(`${owner}: token must be a string`);
    if (!Array.isArray(raw.companies)) throw new ConfigError(`${owner}: companies must be a list`);
    base.companies = raw.companies.map((c, i): PaperclipCompanyCfg => {
      if (!isObj(c) || !str(c.id)) throw new ConfigError(`${owner}: companies[${i}] needs an id`);
      return { id: (c.id as string).trim().toLowerCase(), team: typeof c.team === 'string' ? c.team : undefined, color: color(c.color, owner), token: typeof c.token === 'string' ? c.token : undefined };
    });
  } else if (raw.kind === 'redis-alerts') {
    const key = raw.redisKey;
    if (typeof key !== 'string' || !/^[\w:.-]{1,128}$/.test(key)) throw new ConfigError(`${owner}: redisKey must match [A-Za-z0-9_:.-]`);
    base.redisKey = key;
  } else if (raw.kind === 'ingest') {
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
  const connectors = rawConnectors.map((c, i) => {
    const owner = isObj(c) && typeof c.id === 'string' ? `connector "${c.id}"` : `connectors[${i}]`;
    const v = validateConnector(substitute(c, env, owner), i);
    if (seen.has(v.id)) throw new ConfigError(`duplicate connector id "${v.id}"`);
    seen.add(v.id);
    return v;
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
    version: 1, tenant: (top.tenant as string | undefined) ?? 'self', staleAfterMin: stale, connectors, infra, notices: [],
  };
}

/** OPENCLAW_AGENTS="alpha,beta" -> agents keyed alpha, beta (name = the key). Richer fields need a config file. */
function agentsFromEnv(v: string | undefined): OpenClawAgentCfg[] {
  const keys = [...new Set((v ?? '').split(',').map(k => k.trim()).filter(k => /^[A-Za-z0-9_-]{1,32}$/.test(k)))];
  return keys.map(key => ({ key, name: key.charAt(0).toUpperCase() + key.slice(1), tag: key.slice(0, 2).toUpperCase() }));
}

/**
 * Config from env vars when there is no config file. Never throws and never guesses a host:
 * a connector whose address is missing is left out and `notices` says why.
 */
export function synthesizeConfig(env: Env = process.env): AppConfig {
  const connectors: ConnectorConfig[] = [];
  const notices: string[] = [];
  const clean = (v: string | undefined) => v?.trim().replace(/\/+$/, '') ?? '';

  if (clean(env.OPENCLAW_BASE_URL)) {
    connectors.push({
      id: 'openclaw', kind: 'openclaw', team: 'OpenClaw', color: 1, capabilities: ['agents'], statusSource: 'redis',
      baseUrl: clean(env.OPENCLAW_BASE_URL), token: env.OPENCLAW_GATEWAY_TOKEN || '', agents: agentsFromEnv(env.OPENCLAW_AGENTS),
    } satisfies OpenClawConfig);
    if (!agentsFromEnv(env.OPENCLAW_AGENTS).length) notices.push('OpenClaw has no agents: set OPENCLAW_AGENTS (comma-separated keys) or use a config file.');
  } else notices.push('OpenClaw connector disabled: OPENCLAW_BASE_URL is not set.');

  const ids = [...new Set((env.PAPERCLIP_COMPANY_IDS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean))];
  if (ids.length && !clean(env.PAPERCLIP_BASE_URL)) {
    notices.push('Paperclip connector disabled: PAPERCLIP_COMPANY_IDS is set but PAPERCLIP_BASE_URL is not.');
  } else if (ids.length) {
    connectors.push({
      id: 'paperclip', kind: 'paperclip', capabilities: ['agents'], baseUrl: clean(env.PAPERCLIP_BASE_URL),
      token: env.PAPERCLIP_API_KEY?.trim() || '',
      companies: ids.map((id, i) => ({ id, color: ((i % 5) + 2) as Color })),
    } satisfies PaperclipConfig);
  }

  // Off unless asked for: a Redis list of alerts that can be approved/rejected from the Approvals page.
  const alertsKey = env.GREMLYTE_ALERTS_KEY?.trim();
  if (alertsKey) connectors.push({ id: 'alerts', kind: 'redis-alerts', capabilities: ['approvals'], redisKey: alertsKey } satisfies RedisAlertsConfig);
  return { version: 1, tenant: 'self', staleAfterMin: 15, connectors, infra: infraFromEnv(env.GREMLYTE_INFRA, notices), notices };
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
  const raw = JSON.parse(row.config_json);
  const secrets = row.secrets_enc ? decryptSecrets(row.id, row.secrets_enc) : {};
  const decide = raw.approvals?.decide;
  if (row.kind === 'openclaw' || row.kind === 'paperclip') outboundUrl(raw.baseUrl);
  if (decide) outboundUrl(String(decide.url).replace(/\{(id|action)\}/g, 'example'));
  return validateConnector({
    ...raw, id: row.id, kind: row.kind, origin: 'ui', token: secrets.token,
    ...(decide && { approvals: { ...raw.approvals, decide: { ...decide, bearer: secrets.bearer } } }),
  }, 0);
}

export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function mergeConfig(base: AppConfig, connectors: ConnectorRow[], infra: Required<Pick<InfraCheck, 'id' | 'name' | 'url'>>[]): AppConfig {
  const merged = { ...base, connectors: [...base.connectors], infra: [...base.infra] };
  for (const row of connectors) {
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
  return (g.gremlyteConfig = mergeConfig(
    loadConfig(),
    db.prepare('SELECT id, kind, config_json, secrets_enc FROM connectors ORDER BY id').all() as ConnectorRow[],
    db.prepare('SELECT id, name, url FROM infra_checks ORDER BY name').all() as { id: string; name: string; url: string }[],
  ));
}

export function reloadConfig(): void {
  delete g.gremlyteConfig;
  delete g.gremlyteHub;
}
