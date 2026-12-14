// An alert list as approvals: list + decide over a Redis list via ctx.alertStore.
// The list is rewritten with an atomic compare-and-set (LSET), never del + rpush.
// No next/db/redis imports.
import { createHash } from 'node:crypto';
import type { RedisAlertsConfig } from '../config.ts';
import { ConflictError, type ApprovalItem, type Connector, type ConnectorCtx, type ConnectorFactory } from '../types.ts';

interface Alert { id?: string; message?: string; level?: string; timestamp?: string; source?: string; resolved?: string; resolvedAt?: string; [k: string]: unknown }

// Some writers push alerts with no id; derive a stable one from the raw entry.
const fallbackId = (raw: string) => createHash('sha1').update(raw).digest('hex').slice(0, 12);
const LEVELS: Record<string, ApprovalItem['level']> = { info: 'info', warn: 'warn', warning: 'warn', error: 'critical', critical: 'critical', crit: 'critical', draft: 'draft' };

function parse(raw: string): Alert {
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === 'object' && !Array.isArray(o)) return { ...o, id: typeof o.id === 'string' && o.id ? o.id : fallbackId(raw) };
  } catch { /* not JSON */ }
  return { id: fallbackId(raw), message: raw, level: 'info', source: 'unknown' };
}

export const redisAlerts: ConnectorFactory<RedisAlertsConfig> = (cfg, ctx: ConnectorCtx): Connector => {
  const key = cfg.redisKey;
  const store = () => ctx.alertStore!;

  return {
    id: cfg.id, kind: 'redis-alerts',
    capabilities: {
      approvals: {
        async list(): Promise<ApprovalItem[]> {
          const raws = await store().range(key, 200);
          return raws.map(raw => {
            const a = parse(raw);
            const resolved = a.resolved === 'approved' || a.resolved === 'rejected' || a.resolved === 'failed' ? a.resolved : undefined;
            const ts = typeof a.timestamp === 'string' && Number.isFinite(Date.parse(a.timestamp)) ? a.timestamp : new Date().toISOString();
            return {
              id: `${cfg.id}:${a.id}`, source: cfg.id, ts, kind: 'generic', title: String(a.message ?? '').slice(0, 500) || 'Alert',
              level: LEVELS[String(a.level ?? 'info').toLowerCase()] ?? 'info',
              fields: typeof a.source === 'string' ? { from: a.source.slice(0, 100) } : undefined,
              state: resolved ?? 'pending', decisions: resolved ? [] : ['approve', 'reject'], sideEffect: 'none',
              decidedAt: typeof a.resolvedAt === 'string' ? a.resolvedAt : undefined,
            } satisfies ApprovalItem;
          });
        },
        async decide(_c, item, d) {
          const id = item.id.slice(cfg.id.length + 1);
          const state = d === 'approve' ? 'approved' : 'rejected';
          for (let attempt = 0; attempt < 3; attempt++) {
            const raw = (await store().range(key, 1000)).find(r => parse(r).id === id);
            if (!raw) throw new ConflictError('this alert no longer exists');
            const a = parse(raw);
            if (a.resolved) throw new ConflictError(`already ${a.resolved}`);
            if (await store().replace(key, raw, JSON.stringify({ ...a, id, resolved: state, resolvedAt: new Date().toISOString() }))) return { state };
          }
          throw new ConflictError('the alert list changed while deciding; try again');
        },
      },
    },
  };
};
