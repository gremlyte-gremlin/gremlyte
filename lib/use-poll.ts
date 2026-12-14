'use client';

import { useEffect, useState } from 'react';

export interface PollState<T> {
  /** null = not loaded yet; keeps the last good value when a later fetch fails. */
  data: T | null;
  /** The latest fetch failed: show an error, not an empty state. */
  error: boolean;
  updatedAt?: string;
}

/** GET `url` every `ms`. */
export function usePollState<T>(url: string, ms: number): PollState<T> {
  const [state, setState] = useState<PollState<T>>({ data: null, error: false });
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json() as T;
        if (!controller.signal.aborted) setState({ data, error: false, updatedAt: new Date().toISOString() });
      } catch {
        if (!controller.signal.aborted) setState(s => ({ ...s, error: true }));
      }
    };
    void load();
    const timer = setInterval(load, ms);
    return () => { clearInterval(timer); controller.abort(); };
  }, [url, ms]);
  return state;
}

/** Just the data: null = not loaded (or failed before any success). */
export function usePoll<T>(url: string, ms: number): T | null {
  return usePollState<T>(url, ms).data;
}
