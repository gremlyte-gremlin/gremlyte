// Push connector: reads back what sources posted to /api/ingest/* (via ctx.store) and, for
// approvals, calls the decide template from config. Decide URLs never come from payloads (SSRF).
// No next/db/redis imports.
import type { IngestConfig } from '../config.ts';
import { DEFAULT_INGEST_KINDS } from '../ingest.ts';
import { ConnectorError, NotConfiguredError, NotSentError, type AgentRow, type ApprovalItem, type Connector, type ConnectorCtx, type ConnectorFactory, type DecideResult } from '../types.ts';

const DEFAULT_DECIDE_TIMEOUT_MS = 30_000;
// Errors that can only happen before any byte reaches the source.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_INVALID_URL']);
// True only if every error in the cause chain (and every AggregateError member) is a pre-send code. Anything else is ambiguous.
function notSent(e: unknown, depth = 0): boolean {
  const x = e as { code?: string; cause?: unknown; errors?: unknown[] } | null;
  if (!x || typeof x !== 'object' || depth > 5) return false;
  if (Array.isArray(x.errors)) return x.errors.length > 0 && x.errors.every(s => notSent(s, depth + 1));
  if (x.code && NOT_SENT.has(x.code)) return true;
  return x.cause !== undefined && notSent(x.cause, depth + 1);
}
const fill = (t: string, v: Record<string, string>) => t.replace(/\{(id|action|reason)\}/g, (_m, k: string) => v[k] ?? '');

export const ingest: ConnectorFactory<IngestConfig> = (cfg, ctx: ConnectorCtx): Connector => {
  const accepts = cfg.accepts ?? DEFAULT_INGEST_KINDS;
  // A group chosen in Settings wins over what the agent reports. Older rows stored the source name when it was left blank.
  const group = cfg.origin === 'ui' && cfg.team !== cfg.name ? cfg.team : undefined;
  const fallback = cfg.team || (cfg.origin === 'ui' ? 'Ungrouped' : cfg.id);
  const store = () => ctx.store ?? (() => { throw new ConnectorError(`connector "${cfg.id}": no ingest store`); })();
  const tpl = cfg.approvals?.decide;

  async function decide(_c: ConnectorCtx, item: ApprovalItem, d: 'approve' | 'reject', reason?: string): Promise<DecideResult> {
    if (!tpl) {
      if (cfg.approvals?.requireDecide) throw new NotConfiguredError(cfg.approvals.decideNotice || `connector "${cfg.id}": decisions are not configured`);
      return { state: d === 'approve' ? 'approved' : 'rejected', result: 'The decision is saved for the agent to see the next time it checks.' };
    }
    const externalId = item.id.slice(cfg.id.length + 1);
    const action = d;
    const vars = { id: encodeURIComponent(externalId), action, reason: reason ?? '' };
    const body = tpl.body && Object.fromEntries(Object.entries(tpl.body).map(([k, v]) => [k, fill(v, { ...vars, id: externalId })]));
    const res = await ctx.fetch(fill(tpl.url, vars), {
      method: tpl.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', ...(tpl.bearer ? { Authorization: `Bearer ${tpl.bearer}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(tpl.timeoutMs ?? DEFAULT_DECIDE_TIMEOUT_MS),
    }).catch((e: unknown) => { throw notSent(e) ? new NotSentError('could not reach the source') : e; });
    // UI callbacks use the HTTP result only; never relay arbitrary upstream bodies into approval history.
    if (cfg.origin === 'ui') {
      await res.body?.cancel();
      return res.ok ? { state: d === 'approve' ? 'approved' : 'rejected' }
        : { state: 'failed', result: `Callback returned HTTP ${res.status}.` };
    }
    const p = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; output?: string } | null;
    if (!res.ok || p?.ok === false) {
      return { state: 'failed', result: p?.error || `upstream returned HTTP ${res.status}` };
    }
    return { state: d === 'approve' ? 'approved' : 'rejected', result: p?.output };
  }

  return {
    id: cfg.id, kind: 'ingest',
    capabilities: {
      agents: accepts.includes('agents') ? {
        async list() {
          const rows: AgentRow[] = await store().agents(cfg.id);
          return rows.map(a => ({ ...a, team: group ?? (a.team === cfg.id ? fallback : a.team), color: a.color ?? cfg.color }));
        },
      } : undefined,
      approvals: accepts.includes('approvals') ? {
        list: async () => {
          const items = await store().approvals(cfg.id);
          // Existing queued approvals must also require confirmation if a callback was added later.
          return cfg.origin === 'ui' && tpl ? items.map(item => ({
            ...item, sideEffect: item.sideEffect === 'irreversible' ? 'irreversible' : 'external',
            confirmText: 'This sends a decision to the configured callback.',
          })) : items;
        },
        decide, timeoutMs: (tpl?.timeoutMs ?? DEFAULT_DECIDE_TIMEOUT_MS) + 5_000,
      } : undefined,
    },
  };
};
