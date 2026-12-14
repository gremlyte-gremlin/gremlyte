'use client';

import { useSyncExternalStore } from 'react';
import type { RosterAgent } from '@/lib/connectors/types';
import type { SourceError } from '@/lib/connectors/hub';

export interface RosterState {
  /** null = still loading; [] = loaded and empty. */
  agents: RosterAgent[] | null;
  errors: SourceError[];
  history: Record<string, (string | null)[]>;
  updatedAt?: string;
}

// One shared poll for every subscriber (Overview, Agents, Activity, Work).
const POLL_MS = 5000;
const LOADING: RosterState = { agents: null, errors: [], history: {} };
let state = LOADING;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let controller: AbortController | undefined;

async function load(signal: AbortSignal) {
  let next: RosterState;
  try {
    const res = await fetch('/api/roster', { signal });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data?.agents)) throw new Error();
    next = { agents: data.agents, errors: Array.isArray(data.errors) ? data.errors : [], history: data.history ?? {}, updatedAt: new Date().toISOString() };
  } catch {
    if (signal.aborted) return;
    next = { ...state, agents: state.agents ?? [], errors: [{ source: 'roster', error: 'Could not load the roster.' }] };
  }
  state = next;
  listeners.forEach(l => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (listeners.size === 1) {
    controller = new AbortController();
    const signal = controller.signal;
    void load(signal);
    timer = setInterval(() => void load(signal), POLL_MS);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) { clearInterval(timer); timer = undefined; controller?.abort(); }
  };
}

export function useRoster(): RosterState {
  return useSyncExternalStore(subscribe, () => state, () => LOADING);
}

/** The key an agent is known by in activity/task data: the part of the id after `${source}:`. */
export const agentKey = (a: RosterAgent) => a.id.slice(a.source.length + 1);

/** Resolve an inspector's stable ID in the latest (possibly reordered) roster. */
export function agentIndex(agents: readonly Pick<RosterAgent, 'id'>[], id?: string | null) {
  return agents.findIndex(agent => agent.id === id);
}

/** Group by team in first-appearance order (stable), so table rows and keyboard index agree. */
export function sortByTeam(agents: RosterAgent[]): RosterAgent[] {
  const order = [...new Set(agents.map(a => a.team))];
  return [...agents].sort((a, b) => order.indexOf(a.team) - order.indexOf(b.team));
}
