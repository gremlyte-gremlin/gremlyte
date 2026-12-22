// Server-side hub: builds connector instances from config, fans out with per-connector timeouts
// and errors, and applies the STALE rule / status normalization (see merge.ts).
// The hub supplies SQLite access to connectors.
import { outboundFetch, outboundUrl } from '../outbound.ts';
import { getDb, getStatusHistory, insertLogEntry, recordStatusSnapshot } from '@/lib/db';
import { listApprovalItems, listIngestAgents } from '@/lib/ingest-store';
import { getConfig, type AppConfig, type ConnectorConfig, type IngestConfig } from './config.ts';
import { runDecide, runReset, withTimeout, type DecideDeps, type DecideOutcome } from './decide.ts';
import { FACTORIES } from './registry.ts';
import { bucketHistory, finalizeAgent } from './merge.ts';
import { ConnectorError, type ApprovalItem, type Connector, type ConnectorCtx, type RosterAgent } from './types.ts';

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
      // A managed callback must never send credentials to a different origin.
      const callback = (cfg as IngestConfig).approvals?.decide;
      const base = callback?.url.replace(/\{(id|action)\}/g, 'example');
      if (!base || target.origin !== outboundUrl(base).origin) throw new ConnectorError('Source request is outside its configured origin.');
      return outboundFetch(input, init, callback?.timeoutMs);
    },
    log: msg => console.log(`[connector:${cfg.id}] ${msg}`),
    store: {
      agents: async source => listIngestAgents(getDb(), tenantId, source),
      approvals: async source => listApprovalItems(getDb(), tenantId, source),
    },
  };
}

const timed = <T>(p: Promise<T>) => withTimeout(p, CALL_TIMEOUT_MS);

function describe(source: string, e: unknown): SourceError {
  console.error(`[hub] ${source}:`, e);
  return { source, error: e instanceof ConnectorError ? e.message : 'request failed' };
}

const OPEN = new Set(['pending', 'deciding']);

export class Hub {
  readonly instances: Instance[];
  constructor(readonly config: AppConfig) {
    this.instances = config.connectors.flatMap(cfg => {
      const factory = FACTORIES[cfg.kind];
      if (!factory) { console.warn(`[hub] connector "${cfg.id}": kind "${cfg.kind}" is not implemented yet; skipped`); return []; }
      const ctx = makeCtx(cfg, config.tenant);
      return [{ cfg, ctx, connector: factory(cfg as IngestConfig, ctx) }];
    });
  }

  async roster(opts: { record?: boolean } = {}): Promise<{ agents: RosterAgent[]; errors: SourceError[] }> {
    const list = this.instances.filter(i => i.connector.capabilities.agents);
    const results = await Promise.allSettled(list.map(i => timed(i.connector.capabilities.agents!.list(i.ctx))));
    const agents: RosterAgent[] = [];
    const errors: SourceError[] = [];
    const now = Date.now();
    results.forEach((r, n) => {
      const id = list[n].cfg.id;
      if (r.status === 'rejected') { errors.push(describe(id, r.reason)); return; }
      for (const row of r.value) agents.push(finalizeAgent(row, this.config.staleAfterMin, now));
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
    return fn({ tenant: this.config.tenant, inst, db: getDb(), log: insertLogEntry });
  }

}

const g = globalThis as unknown as { gremlyteHub?: Hub };
export function getHub(): Hub {
  return (g.gremlyteHub ??= new Hub(getConfig()));
}
