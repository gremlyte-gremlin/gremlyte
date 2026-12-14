// Pure hub logic: status normalization + STALE rule + field sanitising. Unit-tested.
import { normalizeStatus } from '../status.ts';
import type { AgentRow, RosterAgent } from './types.ts';

const cut = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);

/** http(s) or same-origin path only. */
export function safeHref(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  if (/[\x00-\x1f\x7f-\x9f]/.test(v)) return undefined; // browsers drop tab/CR/LF inside a scheme; reject any control char
  if (v.startsWith('/') && v[1] !== '/' && v[1] !== String.fromCharCode(92)) return v;
  try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:' ? v : undefined; } catch { return undefined; }
}

/**
 * Build the final RosterAgent. A RUNNING agent with no signal for more than staleAfterMin
 * becomes STALE (rawStatus 'STALE', status 'unknown'): covers agents that died mid-task.
 */
export function finalizeAgent(a: AgentRow, staleAfterMin: number, now = Date.now()): RosterAgent {
  let rawStatus = cut(a.rawStatus, 40) ?? 'UNKNOWN';
  let status = normalizeStatus(rawStatus);
  const ts = a.lastSignal ? Date.parse(a.lastSignal) : NaN;
  if (status === 'running' && Number.isFinite(ts) && now - ts > staleAfterMin * 60_000) {
    rawStatus = 'STALE';
    status = normalizeStatus(rawStatus);
  }
  const color = a.color && Number.isInteger(a.color) && a.color >= 1 && a.color <= 6 ? a.color : undefined;
  return {
    id: a.id, source: a.source, team: cut(a.team, 100) ?? a.source, name: cut(a.name, 100) ?? a.id,
    role: cut(a.role, 150), status, rawStatus, task: cut(a.task, 500),
    lastSignal: Number.isFinite(ts) ? a.lastSignal : undefined,
    href: safeHref(a.href), tag: cut(a.tag, 12), color, historyKey: a.historyKey ?? a.id,
  };
}

/** 24 hourly buckets (oldest first); the latest snapshot in an hour wins. */
export function bucketHistory(snaps: { status: string; created_at: string }[], now = Date.now()): (string | null)[] {
  const buckets: (string | null)[] = Array(24).fill(null);
  for (const s of snaps) {
    const age = now - new Date(s.created_at).getTime();
    buckets[23 - Math.min(23, Math.max(0, Math.floor(age / 3_600_000)))] = s.status;
  }
  return buckets;
}

/** A claim younger than this may still have a decision in flight: neither a re-post nor a manual reset may release it. */
export const DECIDING_RESET_MS = 15 * 60_000;
