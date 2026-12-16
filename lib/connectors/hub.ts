// Server-side hub: builds connector instances from config, fans out with per-connector timeouts
// and errors, and applies the STALE rule / status normalization (see merge.ts).
// This is the only place that touches lib/db and lib/redis on behalf of connectors.
import { redis } from '@/lib/redis';
import { outboundFetch, outboundUrl } from '../outbound.ts';
import { getDb, getStatusHistory, insertLogEntry, recordStatusSnapshot } from '@/lib/db';
import { listApprovalItems, listIngestAgents } from '@/lib/ingest-store';
import { getConfig, type AppConfig, type ConnectorConfig, type OpenClawConfig, type IngestConfig } from './config.ts';
import { runDecide, runReset, withTimeout, type DecideDeps, type DecideOutcome } from './decide.ts';
import { FACTORIES } from './registry.ts';
import { bucketHistory, finalizeAgent } from './merge.ts';
import { ConnectorError, type AgentRow, type ApprovalItem, type Connector, type ConnectorCtx, type RosterAgent } from './types.ts';

export interface Instance { cfg: ConnectorConfig; connector: Connector; ctx: ConnectorCtx }
export interface SourceError { source: string; error: string }

const CALL_TIMEOUT_MS = 10_000;

function makeCtx(cfg: ConnectorConfig, tenantId: string): ConnectorCtx {
  return {
    tenantId, instanceId: cfg.id,
    async fetch(input, init) {
      if (cfg.origin !== 'ui') return fetch(input, { cache: 'no-store', signal: AbortSignal.timeout(8000), ...init, redirect: 'error' });
      if (typeof input !== 'string') throw new ConnectorError('Invalid source request.');
      const target = outboundUrl(input);
      // Factories choose paths, but no input may send a credential to a different origin.
      const callback = cfg.kind === 'ingest' ? (cfg as IngestConfig).approvals?.decide : undefined;
      const base = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : callback?.url.replace(/\{(id|action)\}/g, 'example');
      if (!base || target.origin !== outboundUrl(base).origin) throw new ConnectorError('Source request is outside its configured origin.');
      return outboundFetch(input, init, callback?.timeoutMs);
    },
    secret(name) {
      const v = cfg[name];
      if (typeof v !== 'string' || !v) throw new ConnectorError(`connector "${cfg.id}": secret "${name}" is not set`);
      return v;
    },
    log: msg => console.log(`[connector:${cfg.id}] ${msg}`),
    store: {
      agents: async source => listIngestAgents(getDb(), tenantId, source),
      approvals: async source => listApprovalItems(getDb(), tenantId, source),
    },
    alertStore: {
      range: (key, limit) => redis.lrange(key, 0, limit - 1),
      // Compare-and-set in one Lua call: replace the element only if it is still exactly `oldRaw`.
      async replace(key, oldRaw, newRaw) {
        const script = `local l = redis.call('LRANGE', KEYS[1], 0, -1)
for i, v in ipairs(l) do if v == ARGV[1] then redis.call('LSET', KEYS[1], i - 1, ARGV[2]); return 1 end end
return 0`;
        return (await redis.eval(script, 1, key, oldRaw, newRaw)) === 1;
      },
    },
    stateStore: {
      async get(key) {
        const d = await redis.hgetall(key);
        return d && Object.keys(d).length ? d : null;
      },
    },
  };
}

const timed = <T>(p: Promise<T>) => withTimeout(p, CALL_TIMEOUT_MS);

function describe(source: string, e: unknown): SourceError {
  console.error(`[hub] ${source}:`, e);
  return { source, error: e instanceof ConnectorError ? e.message : 'request failed' };
}

const OPEN = new Set(['pending', 'deciding']);

export async function testSource(cfg: ConnectorConfig, tenant: string): Promise<{ count: number; unit: 'agents' | 'alerts' }> {
  const ctx = makeCtx(cfg, tenant);
  const connector = FACTORIES[cfg.kind]?.(cfg, ctx);
  if (!connector || cfg.kind === 'ingest') throw new ConnectorError('Only pull sources can be tested.');
  if (cfg.kind === 'openclaw') {
    const { baseUrl } = cfg as OpenClawConfig;
    const health = await ctx.fetch(baseUrl + '/health', { headers: { Authorization: `Bearer ${ctx.secret('token')}` } });
    await health.body?.cancel();
    if (!health.ok) throw new ConnectorError(`Gateway health returned HTTP ${health.status}.`);
    await timed(redis.ping());
  }
  if (connector.capabilities.agents) {
    const result = await timed(connector.capabilities.agents.list(ctx));
    if (!Array.isArray(result) && result.warnings.length) {
      throw new ConnectorError(`Loaded ${result.agents.length} agents, but some teams were unavailable.`);
    }
    return { count: Array.isArray(result) ? result.length : result.agents.length, unit: 'agents' };
  }
  const alerts = await timed(connector.capabilities.approvals!.list!(ctx));
  return { count: alerts.length, unit: 'alerts' };
}

export class Hub {
  readonly instances: Instance[];
  constructor(readonly config: AppConfig) {
    for (const n of config.notices) console.warn(`[hub] ${n}`);
    this.instances = config.connectors.flatMap(cfg => {
      const factory = FACTORIES[cfg.kind];
      if (!factory) { console.warn(`[hub] connector "${cfg.id}": kind "${cfg.kind}" is not implemented yet; skipped`); return []; }
      const ctx = makeCtx(cfg, config.tenant);
      return [{ cfg, ctx, connector: factory(cfg, ctx) as Connector }];
    });
  }

  of(kind: string) { return this.instances.filter(i => i.cfg.kind === kind); }

  async roster(opts: { record?: boolean; kind?: string } = {}): Promise<{ agents: RosterAgent[]; errors: SourceError[] }> {
    const list = this.instances.filter(i => i.connector.capabilities.agents && (!opts.kind || i.cfg.kind === opts.kind));
    const results = await Promise.allSettled(list.map(async i => {
      const r = await timed(i.connector.capabilities.agents!.list(i.ctx));
      return Array.isArray(r) ? { agents: r, warnings: [] as string[] } : r;
    }));
    const agents: RosterAgent[] = [];
    const errors: SourceError[] = [];
    const now = Date.now();
    results.forEach((r, n) => {
      const id = list[n].cfg.id;
      if (r.status === 'rejected') { errors.push(describe(id, r.reason)); return; }
      r.value.warnings.forEach(w => errors.push({ source: id, error: w }));
      for (const row of r.value.agents as AgentRow[]) agents.push(finalizeAgent(row, this.config.staleAfterMin, now));
    });
    if (opts.record) {
      // Locally observed history; every poll doubles as a sample tick (deduped inside recordStatusSnapshot).
      for (const a of agents) {
        try { recordStatusSnapshot(a.historyKey ?? a.id, (a.rawStatus ?? 'UNKNOWN').toUpperCase(), a.source); } catch { /* history is optional */ }
      }
    }
    return { agents, errors };
  }

  /** 24 hourly status buckets per agent id. */
  history(agents: RosterAgent[]): Record<string, (string | null)[]> {
    const out: Record<string, (string | null)[]> = {};
    for (const a of agents) {
      try { out[a.id] = bucketHistory(getStatusHistory(a.historyKey ?? a.id, 24)); } catch { out[a.id] = bucketHistory([]); }
    }
    return out;
  }

  /** Approval items from every connector. Open = pending/deciding, newest first. */
  async approvals(): Promise<{ open: ApprovalItem[]; done: ApprovalItem[]; errors: SourceError[] }> {
    const list = this.instances.filter(i => i.connector.capabilities.approvals?.list);
    const results = await Promise.allSettled(list.map(i => timed(i.connector.capabilities.approvals!.list!(i.ctx))));
    const all: ApprovalItem[] = [];
    const errors: SourceError[] = [];
    results.forEach((r, n) => { if (r.status === 'fulfilled') all.push(...r.value); else errors.push(describe(list[n].cfg.id, r.reason)); });
    const byTime = (a: ApprovalItem, b: ApprovalItem) => Date.parse(b.decidedAt ?? b.ts) - Date.parse(a.decidedAt ?? a.ts) || 0;
    return {
      open: all.filter(a => OPEN.has(a.state)).sort(byTime),
      done: all.filter(a => !OPEN.has(a.state)).sort(byTime).slice(0, 200),
      errors,
    };
  }

  /** Resolve a full id (`source:external`) or, for the legacy wrappers, a bare id. */
  async findApproval(id: string): Promise<ApprovalItem | undefined> {
    const { open, done } = await this.approvals();
    const all = [...open, ...done];
    return all.find(a => a.id === id) ?? all.find(a => a.id.endsWith(`:${id}`));
  }

  /** Decision flow (docs/connectors.md section 1): see decide.ts. */
  decide(id: string, decision: 'approve' | 'reject', reason: string | undefined, confirmed: unknown, revision: unknown): Promise<DecideOutcome> {
    return this.withInstance(id, deps => runDecide(deps, id, decision, reason, confirmed, revision));
  }

  /** Release an item stuck in `deciding` (session + confirmed only). */
  reset(id: string, confirmed: unknown): Promise<DecideOutcome> {
    return this.withInstance(id, deps => runReset(deps, id, confirmed));
  }

  private async withInstance(id: string, fn: (d: DecideDeps) => Promise<DecideOutcome>): Promise<DecideOutcome> {
    const source = id.split(':')[0];
    const inst = this.instances.find(i => i.cfg.id === source && i.connector.capabilities.approvals?.decide);
    if (!inst) return { status: 404, body: { error: 'unknown approval' } };
    return fn({ tenant: this.config.tenant, inst, db: inst.cfg.kind === 'ingest' ? getDb() : null, log: insertLogEntry });
  }

}

const g = globalThis as unknown as { gremlyteHub?: Hub };
export function getHub(): Hub {
  return (g.gremlyteHub ??= new Hub(getConfig()));
}
