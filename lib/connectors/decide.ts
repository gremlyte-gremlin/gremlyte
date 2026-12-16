// The decision flow (docs/connectors.md section 1), kept free of next/db/redis imports so it can be tested
// with an in-memory SQLite and a fake connector. Hub.decide / Hub.reset are thin wrappers.
import type { DatabaseSync } from 'node:sqlite';
import { claimApproval, finishApproval, readApprovalStatus } from '../ingest-store.ts';
import type { ConnectorConfig } from './config.ts';
import { gateDecision } from './ingest.ts';
import { DECIDING_RESET_MS } from './merge.ts';
import { ConflictError, ConnectorError, NotConfiguredError, NotSentError, type ApprovalItem, type Connector, type ConnectorCtx } from './types.ts';

export interface DecideOutcome { status: number; body: Record<string, unknown> }
export interface DecideLog { agent: string; action: string; status: string; detail: string; consequential: boolean; source: string; tenant_id: string; resource_type: string; resource_id: string; reasoning?: string }
export interface DecideDeps {
  tenant: string;
  inst: { cfg: ConnectorConfig; connector: Connector; ctx: ConnectorCtx };
  /** The SQLite handle for `ingest` connectors (rows we can claim atomically); null for connectors that own their rows. */
  db: DatabaseSync | null;
  log(entry: DecideLog): void;
  now?: number;
}

export function withTimeout<T>(p: Promise<T>, ms: number, err: () => Error = () => new ConnectorError('timed out')): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(err()), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

const listTimeoutMs = 10_000;
const contentChanged = (): DecideOutcome => ({ status: 409, body: { error: 'content changed', state: 'pending' } });

/** `revision` is the ApprovalItem.revision the human was looking at. Approving needs it; rejecting is safe without. */
export async function runDecide(deps: DecideDeps, id: string, decision: 'approve' | 'reject', reason: string | undefined, confirmed: unknown, revision?: unknown): Promise<DecideOutcome> {
  const { inst, db, tenant } = deps;
  const source = inst.cfg.id;
  const caps = inst.connector.capabilities.approvals!;
  let item: ApprovalItem | undefined;
  try { item = (await withTimeout(caps.list!(inst.ctx), listTimeoutMs)).find(a => a.id === id); }
  catch (e) { console.error(`[hub] ${source}:`, e); return { status: 502, body: { error: 'request failed' } }; }
  if (!item) return { status: 404, body: { error: 'unknown approval' } };

  const gate = gateDecision(item, decision, confirmed);
  if (gate) return { status: gate.status, body: gate.body };
  if (decision === 'approve' && item.revision !== undefined && revision !== item.revision) return contentChanged();
  const ext = id.slice(source.length + 1);
  if (db && !claimApproval(db, tenant, source, ext, deps.now, item.revision)) {
    const state = readApprovalStatus(db, tenant, source, ext, deps.now)?.state;
    if (state === 'expired') return { status: 409, body: { error: 'already expired', state } };
    return state === 'pending' ? contentChanged() : { status: 409, body: { error: 'already being decided', state: 'deciding' } };
  }

  let state: 'approved' | 'rejected' | 'failed' | 'deciding';
  let result: string | undefined;
  try {
    const r = await withTimeout(caps.decide!(inst.ctx, item, decision, reason), caps.timeoutMs ?? 30_000, () => new Error('decide timed out'));
    state = r.state; result = r.result;
  } catch (e) {
    // Nothing was sent, so nothing can fire twice: give the claim back.
    if (e instanceof NotConfiguredError || e instanceof NotSentError) {
      if (db) finishApproval(db, tenant, source, ext, 'pending', undefined, undefined, undefined, item.revision);
      return { status: e instanceof NotConfiguredError ? 503 : 502, body: { error: e.message, delivery: 'not-sent' } };
    }
    if (e instanceof ConflictError) return { status: 409, body: { error: e.message } };
    console.error(`[hub] decide ${id}:`, e);
    if (!db) return { status: 502, body: { error: 'request failed' } };
    // The upstream may or may not have acted: keep the claim so nothing can fire twice.
    state = 'deciding';
    result = 'No confirmed outcome from the source. Check its status before retrying.';
  }
  const recorded = !db || finishApproval(db, tenant, source, ext, state, result, undefined, decision, item.revision);
  try {
    deps.log({
      agent: 'dashboard', action: `approval_${decision}`, status: state === 'failed' ? 'failed' : 'completed',
      detail: `${item.title.slice(0, 200)} -> ${state}${result ? `: ${result.slice(0, 300)}` : ''}${recorded ? '' : ' (not recorded: the source replaced the request meanwhile)'}`, consequential: item.sideEffect !== 'none',
      source, tenant_id: tenant, resource_type: 'approval', resource_id: id, reasoning: reason?.slice(0, 500),
    });
  } catch (e) { console.error('[hub] decision log failed:', e); }
  // The source may have acted on the earlier version, so this must not read as "nothing was sent".
  if (!recorded) return { status: 409, body: { error: 'request replaced while deciding' } };
  const ok = state === 'approved' || state === 'rejected';
  return { status: ok ? 200 : state === 'deciding' ? 504 : 502, body: ok ? { ok: true, state, result } : { ok: false, state, error: result ?? 'failed', result } };
}

/** Manual release of an item stuck in `deciding` (the operator has checked the source). Needs confirmed:true. */
export async function runReset(deps: DecideDeps, id: string, confirmed: unknown): Promise<DecideOutcome> {
  const { inst, db, tenant } = deps;
  const source = inst.cfg.id;
  if (!db) return { status: 400, body: { error: 'reset is not available for this source' } };
  let item: ApprovalItem | undefined;
  try { item = (await withTimeout(inst.connector.capabilities.approvals!.list!(inst.ctx), listTimeoutMs)).find(a => a.id === id); }
  catch (e) { console.error(`[hub] ${source}:`, e); return { status: 502, body: { error: 'request failed' } }; }
  if (!item) return { status: 404, body: { error: 'unknown approval' } };
  if (item.state !== 'deciding') return { status: 409, body: { error: `not stuck: ${item.state}`, state: item.state } };
  // Only a claim older than the stale threshold (and than the decide timeout plus a margin) is safe to release.
  const minAge = Math.max(DECIDING_RESET_MS, (inst.connector.capabilities.approvals?.timeoutMs ?? 30_000) + 60_000);
  const claimed = item.claimedAt ? Date.parse(item.claimedAt) : NaN;
  if (!Number.isFinite(claimed) || (deps.now ?? Date.now()) - claimed < minAge) return { status: 409, body: { error: 'a decision may still be in flight', state: 'deciding' } };
  if (confirmed !== true) return { status: 409, body: { error: 'confirmation required', confirmText: 'Reset only after checking the source did not act: a retry can publish twice.' } };
  finishApproval(db, tenant, source, id.slice(source.length + 1), 'pending');
  const state = item.expiresAt && Date.parse(item.expiresAt) <= (deps.now ?? Date.now()) ? 'expired' : 'pending';
  try {
    deps.log({ agent: 'dashboard', action: 'approval_reset', status: 'completed', detail: `${item.title.slice(0, 200)} -> ${state} (released from deciding)`, consequential: item.sideEffect !== 'none', source, tenant_id: tenant, resource_type: 'approval', resource_id: id });
  } catch (e) { console.error('[hub] reset log failed:', e); }
  return { status: 200, body: { ok: true, state } };
}
