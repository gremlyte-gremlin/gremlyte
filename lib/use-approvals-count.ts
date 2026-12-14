'use client';

import { useSyncExternalStore } from 'react';

interface Approval {
  id: string;
  state?: string;
}

// Single shared poller for /api/approvals: one fetch loop no matter how many
// components subscribe (sidebar badge, approvals page, Overview later).
const POLL_MS = 10000;
const EMPTY: readonly never[] = [];
let state: { items: readonly Approval[]; count: number; loaded: boolean; error: boolean; updatedAt?: string } = { items: EMPTY, count: 0, loaded: false, error: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let paused = false;

async function load() {
  try {
    const res = await fetch('/api/approvals');
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) throw new Error();
    state = { items: data, count: data.filter((a: Approval) => a.state === 'pending' || a.state === 'deciding').length, loaded: true, error: false, updatedAt: new Date().toISOString() };
  } catch {
    state = { ...state, error: true };
  }
  listeners.forEach(l => l());
}

/** Force a fetch now (e.g. after a decision). */
export const refreshApprovals = load;

/** While true, background polls are skipped so a card isn't swapped out mid-decision. */
export function pauseApprovalsPolling(p: boolean) { paused = p; }

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (listeners.size === 1) {
    load();
    timer = setInterval(() => { if (!paused) load(); }, POLL_MS);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) { clearInterval(timer); timer = undefined; }
  };
}

const getState = () => state;

/** Shared approvals list + pending count + manual refresh. `error` = the last fetch failed (not "nothing pending"). */
export function useApprovals<T extends Approval = Approval>() {
  const s = useSyncExternalStore(subscribe, getState, getState);
  return { items: s.items as T[], count: s.count, loaded: s.loaded, error: s.error, updatedAt: s.updatedAt, refresh: refreshApprovals };
}

/** Pending-approvals count for the sidebar badge. */
export function useApprovalsCount(): number {
  return useApprovals().count;
}
