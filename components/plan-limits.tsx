'use client';

import { useState } from 'react';
import { BlockBar, Disclosure, ErrorNote, Note, Panel, Spinner } from '@/components/tui';
import type { LimitWindow, PlanLimitsAccount } from '@/lib/connectors/ingest';
import { relative } from '@/lib/time';
import { usePollState } from '@/lib/use-poll';

function Windows({ windows, now }: { windows: LimitWindow[]; now: number }) {
  return <ul className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-xs">
    {windows.map(w => <li key={w.key} className="flex max-w-full flex-wrap items-baseline gap-x-2">
      <span className="font-medium [overflow-wrap:anywhere]">{w.label}</span>
      <span aria-hidden="true"><BlockBar value={w.usedPct} max={100} width={8} tone={w.usedPct >= 90 ? 'crit' : w.usedPct >= 70 ? 'warn' : 'accent'} /></span>
      <span className="tabular-nums">{Math.round(w.usedPct)}%</span>
      {w.resetsAt && <span className="whitespace-nowrap text-ink-muted"><span aria-hidden="true">↻ </span>
        {Date.parse(w.resetsAt) > now ? `resets ${relative(w.resetsAt, now)}` : `reset ${relative(w.resetsAt, now)}`}
      </span>}
    </li>)}
  </ul>;
}

export function PlanLimitsPanel() {
  const { data, error, updatedAt } = usePollState<{ accounts: PlanLimitsAccount[]; staleAfterMin: number }>('/api/limits', 60_000);
  const [initialNow] = useState(Date.now);
  const now = updatedAt ? Date.parse(updatedAt) : initialNow;
  return <Panel title="plan limits">
    {error && <ErrorNote>Could not refresh plan limits.{data ? ' Showing the last report.' : ''}</ErrorNote>}
    {!data && !error && <Spinner label="Loading plan limits" />}
    {data?.accounts.length === 0 && <Note>
      No plan limits reported yet. Run the reporter on a machine where Claude Code, Codex, Copilot or Cursor is logged in.{' '}
      Create a source that accepts <code>limits</code>, then set <code>GREMLYTE_URL</code> and <code>GREMLYTE_TOKEN</code>. See <code>docs/plan-limits.md</code> for setup.
    </Note>}
    {!!data?.accounts.length && <ul className="divide-y divide-border">
      {data.accounts.map(a => {
        const primary = a.windows.filter(w => !w.detail);
        const details = a.windows.filter(w => w.detail);
        const stale = Boolean(a.error) || now - Date.parse(a.fetchedAt) > data.staleAfterMin * 60_000;
        return <li key={`${a.provider}:${a.account}`} className="grid min-w-0 gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-4">
          <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
            <span className="font-semibold">{a.provider}</span>{' '}{a.account}{a.plan && <span className="text-ink-muted"> · {a.plan}</span>}
            {stale && <span className="block text-xs text-warn"><span aria-hidden="true">! </span>
              {a.lastGoodAt ? `stale · last updated ${relative(a.lastGoodAt, now)}` : 'stale · no successful report'}
              {a.error && <> · {a.error}</>}
            </span>}
          </div>
          <div className="min-w-0 space-y-2">
            <Windows windows={primary} now={now} />
            {!a.windows.length && <Note>{a.error ? 'No usage available.' : 'No metered windows reported.'}</Note>}
            {details.length > 0 && <Disclosure title="Additional windows"><Windows windows={details} now={now} /></Disclosure>}
          </div>
        </li>;
      })}
    </ul>}
  </Panel>;
}
