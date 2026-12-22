// Ingest primitives (docs/connectors.md section 2): token resolution, payload validation and
// the decide gate. Pure (node:crypto only): shared by the ingest routes, /api/activity and tests.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { AppConfig, IngestConfig } from './config.ts';
import { DECIDING_RESET_MS, safeHref } from './merge.ts';
import type { ApprovalItem, SideEffect } from './types.ts';

export const DEFAULT_INGEST_KINDS = ['agents', 'activity', 'approvals'] as const;
export const INGEST_KINDS = [...DEFAULT_INGEST_KINDS, 'tasks', 'limits'] as const;
export type IngestKind = (typeof INGEST_KINDS)[number];
export const MAX_ITEMS = 100;
export const MAX_BYTES = 256 * 1024;

// ---- tokens ---------------------------------------------------------------

export interface IngestAuth { tenantId: string; connectorId: string; accepts: IngestKind[] }

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * The ONLY place ingest tokens are looked up. Per-connector tokens come from config; DASH_INGEST_TOKEN
 * maps to a `legacy` connector accepting only the original kinds. Unknown or empty token -> null (fail closed).
 */
export function resolveIngestToken(token: string | undefined | null, config: AppConfig, env: Record<string, string | undefined> = process.env): IngestAuth | null {
  if (!token) return null;
  const given = digest(token);
  const matches = (secret: unknown) => typeof secret === 'string' && Boolean(secret) && timingSafeEqual(given, digest(secret));
  const legacy = matches(env.DASH_INGEST_TOKEN?.trim());
  const defaults: IngestKind[] = [...DEFAULT_INGEST_KINDS];
  let hit: IngestAuth | null = null;
  for (const c of config.connectors) {
    if (c.kind !== 'ingest' || !matches(c.token) || hit) continue;
    const accepts = Array.isArray(c.accepts) ? (c.accepts as IngestKind[]) : defaults;
    // Reusing the legacy secret on another connector must not expand its privileges.
    hit = { tenantId: config.tenant, connectorId: c.id, accepts: legacy ? accepts.filter(kind => defaults.includes(kind)) : accepts };
  }
  return hit ?? (legacy ? { tenantId: config.tenant, connectorId: 'legacy', accepts: defaults } : null);
}

export function bearer(authorization: string | null | undefined): string | undefined {
  return /^Bearer\s+(.+)$/i.exec(authorization ?? '')?.[1].trim();
}

// ---- validation -----------------------------------------------------------

type R<T> = { ok: true; value: T } | { ok: false; error: string };
class Bad extends Error {}
const bad = (m: string): never => { throw new Bad(m); };
const wrap = <T>(fn: () => T): R<T> => {
  try { return { ok: true, value: fn() }; } catch (e) { if (e instanceof Bad) return { ok: false, error: e.message }; throw e; }
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Optional string: trimmed and truncated to `max`; a non-string is an error. */
function opt(o: Record<string, unknown>, f: string, max: number): string | undefined {
  const v = o[f];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') return bad(`${f} must be a string`);
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}
function req(o: Record<string, unknown>, f: string, max: number): string {
  return opt(o, f, max) ?? bad(`${f} is required`);
}
// No `/`, `\`, `..` or control chars: externalId ends up in keys, paths and URL segments.
const EXT_ID = /^(?!.*\.\.)[\w.:@+=~-]{1,200}$/;
function extId(o: Record<string, unknown>, required: boolean): string | undefined {
  const v = o.externalId;
  if (v === undefined || v === null) return required ? bad('externalId is required') : undefined;
  if (typeof v !== 'string' || !EXT_ID.test(v)) return bad('externalId must be 1-200 chars of [A-Za-z0-9_.:@+=~-] and not contain ".."');
  return v;
}
export function validateApprovalExternalId(externalId: unknown): R<string> {
  return wrap(() => extId({ externalId }, true)!);
}
function iso(o: Record<string, unknown>, f: string): string | undefined {
  const v = opt(o, f, 40);
  if (v === undefined) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : bad(`${f} must be an ISO timestamp`);
}
function href(o: Record<string, unknown>, f: string): string | undefined {
  const v = opt(o, f, 2000);
  return v === undefined ? undefined : safeHref(v) ?? bad(`${f} must be an http(s) URL or a same-origin path`);
}

export interface IngestAgent { externalId: string; name: string; team?: string; role?: string; status: string; task?: string; lastSignal?: string; href?: string; tag?: string; color?: 1 | 2 | 3 | 4 | 5 | 6 }
export function validateAgent(raw: unknown): R<IngestAgent> {
  return wrap(() => {
    const o = isObj(raw) ? raw : bad('item must be an object');
    const color = o.color;
    if (color !== undefined && !(typeof color === 'number' && Number.isInteger(color) && color >= 1 && color <= 6)) bad('color must be an integer 1-6');
    return {
      externalId: extId(o, true)!, name: req(o, 'name', 100), team: opt(o, 'team', 100), role: opt(o, 'role', 150),
      status: opt(o, 'status', 40) ?? 'unknown', task: opt(o, 'task', 500), lastSignal: iso(o, 'lastSignal'),
      href: href(o, 'href'), tag: opt(o, 'tag', 12), color: color as IngestAgent['color'],
    };
  });
}

export interface LimitWindow {
  key: string; label: string; usedPct: number;
  quantity?: { used: number; total: number; unit: string }; resetsAt?: string; detail?: boolean;
}

export interface IngestLimits {
  provider: string; account: string; plan?: string; host?: string;
  fetchedAt: string; error?: string; windows: LimitWindow[];
}

export interface PlanLimitsAccount extends IngestLimits {
  source: string; stale: boolean; lastGoodAt?: string;
}

function limitsDate(v: unknown, field: string): string {
  if (typeof v !== 'string') return bad(`${field} must be an ISO timestamp`);
  const m = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(v);
  const t = m ? Date.parse(v) : NaN;
  if (!m || !Number.isFinite(t) || new Date(m[1]).toJSON()?.slice(0, 10) !== m[1] || new Date(t).toISOString().length !== 24) {
    return bad(`${field} must be an ISO timestamp`);
  }
  return new Date(t).toISOString();
}

function limitText(o: Record<string, unknown>, field: string, max: number): string | undefined {
  if (o[field] === undefined) return;
  const v = o[field];
  if (typeof v !== 'string' || v.trim().length > max || !v.trim()) return bad(`${field} must be a non-empty string (up to ${max} chars)`);
  return v.trim();
}

const limitNumber = (v: unknown, f: string): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : bad(`${f} must be a finite number`);

export function validateLimits(raw: unknown, nowMs = Date.now()): R<IngestLimits> {
  return wrap(() => {
    const o = isObj(raw) ? raw : bad('item must be an object');
    const fetchedAt = limitsDate(o.fetchedAt, 'fetchedAt');
    const age = nowMs - Date.parse(fetchedAt);
    if (age < -5 * 60_000 || age > 24 * 60 * 60_000) {
      return bad('fetchedAt must be at most 5 minutes ahead and at most 24 hours old');
    }
    const provider = typeof o.provider === 'string' && /^[a-z0-9-]{1,40}$/.test(o.provider) ? o.provider : bad('invalid provider');
    const input = Array.isArray(o.windows) && o.windows.length <= 12 ? o.windows : bad('windows must be a list of at most 12 items');
    const keys = new Set<string>();
    const windows: LimitWindow[] = input.map(raw => {
      const w = isObj(raw) ? raw : bad('window must be an object');
      const key = typeof w.key === 'string' && /^[a-z0-9_]{1,60}$/.test(w.key) ? w.key : bad('invalid window key');
      if (keys.has(key)) bad('duplicate window key');
      keys.add(key);
      const q = w.quantity;
      if (q !== undefined && !isObj(q)) return bad('quantity must be an object');
      return {
        key, label: limitText(w, 'label', 30) ?? bad('label is required'),
        usedPct: Math.max(0, Math.min(100, limitNumber(w.usedPct, 'usedPct'))),
        quantity: q && { used: limitNumber(q.used, 'used'), total: limitNumber(q.total, 'total'), unit: limitText(q, 'unit', 20) ?? bad('unit is required') },
        resetsAt: w.resetsAt === undefined ? undefined : limitsDate(w.resetsAt, 'resetsAt'),
        detail: w.detail === undefined || typeof w.detail === 'boolean' ? w.detail : bad('detail must be a boolean'),
      };
    });
    return {
      provider, account: limitText(o, 'account', 100) ?? bad('account is required'),
      plan: limitText(o, 'plan', 60), host: limitText(o, 'host', 100), error: limitText(o, 'error', 300),
      fetchedAt, windows,
    };
  });
}

const NON_COMPLETION = new Set(['failed', 'error', 'blocked']);
export interface IngestActivity {
  externalId?: string; agent: string; action?: string; detail?: string; model?: string; status: string; consequential: boolean;
  resource_type?: string; resource_id?: string; reasoning?: string; before?: string; after?: string;
}
/** Accepts both the spec shape (resource{type,id}, before, after) and the legacy /api/activity names. */
export function validateActivity(raw: unknown): R<IngestActivity> {
  return wrap(() => {
    const o = isObj(raw) ? raw : bad('item must be an object');
    const res = isObj(o.resource) ? o.resource : {};
    let status = (opt(o, 'status', 40) ?? 'completed').toLowerCase();
    if (status === 'idle') status = 'completed';
    const detail = opt(o, 'detail', 2000);
    if (NON_COMPLETION.has(status) && !detail) bad(`detail is required when status is ${status}`);
    return {
      externalId: extId(o, false), agent: req(o, 'agent', 100), action: opt(o, 'action', 100), detail, model: opt(o, 'model', 100),
      status, consequential: o.consequential === true || ['1', 'true', 'yes'].includes(String(o.consequential).toLowerCase()),
      resource_type: opt(res, 'type', 100) ?? opt(o, 'resource_type', 100), resource_id: opt(res, 'id', 200) ?? opt(o, 'resource_id', 200),
      reasoning: opt(o, 'reasoning', 2000), before: opt(o, 'before', 2000) ?? opt(o, 'before_value', 2000), after: opt(o, 'after', 2000) ?? opt(o, 'after_value', 2000),
    };
  });
}

export const SIDE_EFFECTS: SideEffect[] = ['none', 'external', 'irreversible'];
/** The stricter of two side-effect levels: a source can raise, never lower, its connector's default. */
export const stricter = (a: SideEffect | undefined, b: SideEffect | undefined): SideEffect =>
  SIDE_EFFECTS[Math.max(SIDE_EFFECTS.indexOf(a ?? 'none'), SIDE_EFFECTS.indexOf(b ?? 'none'))];

export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'failed';
export interface IngestApproval {
  externalId: string; title: string; kind: string; level?: ApprovalItem['level']; body?: string;
  fields?: Record<string, string | number | boolean | null>; media: { url: string; alt?: string }[];
  state: ApprovalState; decisions: ('approve' | 'reject')[]; sideEffect?: SideEffect; confirmText?: string; result?: string; ts?: string; expiresAt?: string;
}
export function validateApproval(raw: unknown): R<IngestApproval> {
  return wrap(() => {
    const o = isObj(raw) ? raw : bad('item must be an object');
    const state = (opt(o, 'state', 20) ?? 'pending') as ApprovalState;
    if (!['pending', 'approved', 'rejected', 'failed'].includes(state)) bad('state must be pending, approved, rejected or failed');
    const kind = opt(o, 'kind', 40) ?? 'generic';
    if (!/^[A-Za-z0-9_-]+$/.test(kind)) bad('kind must match [A-Za-z0-9_-]');
    const level = opt(o, 'level', 20);
    if (level && !['info', 'warn', 'critical', 'draft'].includes(level)) bad('level must be info, warn, critical or draft');
    const sideEffect = opt(o, 'sideEffect', 20) as SideEffect | undefined;
    if (sideEffect && !SIDE_EFFECTS.includes(sideEffect)) bad('sideEffect must be none, external or irreversible');

    let fields: IngestApproval['fields'];
    if (o.fields !== undefined) {
      if (!isObj(o.fields)) bad('fields must be an object');
      const entries = Object.entries(o.fields as Record<string, unknown>);
      if (entries.length > 20) bad('fields may have at most 20 keys');
      fields = {};
      for (const [k, v] of entries) {
        if (k.length > 40) bad('field names are limited to 40 chars');
        if (v === null || typeof v === 'number' || typeof v === 'boolean') fields[k] = v;
        else if (typeof v === 'string') fields[k] = v.slice(0, 500);
        else bad(`field ${k} must be a string, number, boolean or null`);
      }
    }
    const media: IngestApproval['media'] = [];
    if (o.media !== undefined) {
      if (!Array.isArray(o.media) || o.media.length > 4) bad('media must be a list of at most 4 items');
      for (const m of o.media as unknown[]) {
        if (!isObj(m)) bad('media items must be objects');
        const url = req(m as Record<string, unknown>, 'url', 2000);
        if (!/^https?:\/\//i.test(url) || !safeHref(url)) bad('media url must be http(s)');
        media.push({ url, alt: opt(m as Record<string, unknown>, 'alt', 200) });
      }
    }
    let decisions: IngestApproval['decisions'] = state === 'pending' ? ['approve', 'reject'] : [];
    if (o.decisions !== undefined) {
      if (!Array.isArray(o.decisions) || !o.decisions.every(d => d === 'approve' || d === 'reject')) bad('decisions must be a list of approve/reject');
      decisions = state === 'pending' ? [...new Set(o.decisions as ('approve' | 'reject')[])] : [];
    }
    return {
      externalId: extId(o, true)!, title: req(o, 'title', 200), kind, level: level as IngestApproval['level'], body: opt(o, 'body', 4000),
      fields, media, state, decisions, sideEffect, confirmText: opt(o, 'confirmText', 200), result: opt(o, 'result', 1000), ts: iso(o, 'ts') ?? iso(o, 'createdAt'),
      // Strict (an offset is required): guessing a timezone here would move the deadline by hours.
      expiresAt: o.expiresAt === undefined || o.expiresAt === null ? undefined : limitsDate(o.expiresAt, 'expiresAt'),
    };
  });
}

/** Shared by REST and MCP so the source's configured approval floor always applies. */
export function applyApprovalDefaults(a: IngestApproval, config: AppConfig, auth: IngestAuth): IngestApproval {
  const connector = config.connectors.find((c): c is IngestConfig => c.id === auth.connectorId && c.kind === 'ingest');
  return { ...a, sideEffect: stricter(a.sideEffect, connector?.approvals?.defaultSideEffect),
    confirmText: a.confirmText ?? connector?.approvals?.confirmText };
}

/** One object or `{items:[...]}`; at most MAX_ITEMS. */
export function parseBatch(body: unknown): { items: unknown[] } | { error: string } {
  const items = isObj(body) && Array.isArray(body.items) ? body.items : isObj(body) ? [body] : null;
  if (!items) return { error: 'body must be an object or {items:[...]}' };
  if (!items.length) return { error: 'no items' };
  if (items.length > MAX_ITEMS) return { error: `at most ${MAX_ITEMS} items per request` };
  return { items };
}

// ---- approvals ------------------------------------------------------------

/** post_result-style JSON ({"output": ..} / {"error": ..}) -> readable text. Anything else is returned as-is. */
export function readableResult(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw);
    if (p && typeof p === 'object') return String(p.output || p.error || raw);
  } catch { /* plain text */ }
  return raw;
}

export { DECIDING_RESET_MS };
/**
 * State after a source re-posts an approval. A source's `pending` must never undo a decision in
 * flight or taken (that would allow a second publish); a terminal state from the source always wins.
 * A decision stuck in `deciding` for DECIDING_RESET_MS (measured from claimed_at, not updated_at: re-posts bump that)
 * is released if the source still says pending.
 */
export function mergeState(existing: { state: string; claimedAtMs: number } | undefined, incoming: ApprovalState, nowMs: number): string {
  if (incoming !== 'pending' || !existing) return incoming;
  if (existing.state === 'deciding') return Number.isFinite(existing.claimedAtMs) && nowMs - existing.claimedAtMs > DECIDING_RESET_MS ? 'pending' : 'deciding';
  return existing.state === 'failed' ? 'pending' : existing.state;
}

export type Gate = { status: number; body: { error: string; confirmText?: string; state?: string } } | null;
/** The server-side decide gate. Approving something with an external side effect needs `confirmed === true`. */
export function gateDecision(item: Pick<ApprovalItem, 'state' | 'decisions' | 'sideEffect' | 'confirmText'>, decision: 'approve' | 'reject', confirmed: unknown): Gate {
  if (item.state !== 'pending') return { status: 409, body: { error: `already ${item.state}`, state: item.state } };
  if (!item.decisions.includes(decision)) return { status: 400, body: { error: `${decision} is not available for this item` } };
  if (decision === 'approve' && item.sideEffect !== 'none' && confirmed !== true) {
    return { status: 409, body: { error: 'confirmation required', confirmText: item.confirmText || 'This has an external side effect.' } };
  }
  return null;
}
