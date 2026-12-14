'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { PlanLimitsPanel } from '@/components/plan-limits';
import { AgentRoster, type ActivityItem } from '@/components/agent-table';
import { DataTable, ErrorNote, PageHeader, Panel, Spinner, StatusGlyph } from '@/components/tui';
import { agentKey, sortByTeam, useRoster } from '@/lib/use-roster';
import { useApprovals } from '@/lib/use-approvals-count';
import { relative } from '@/lib/time';
import { usePollState } from '@/lib/use-poll';

interface PendingApproval { id: string; title: string; level?: string; source?: string; ts?: string; state?: string }
interface InfraData { services: { ok: boolean }[] }

function Meter({ title, value, sub, href, warn, error, updatedAt, partial }: {
  title: string; value?: string | number; sub: string; href: string; warn?: boolean;
  error?: boolean; updatedAt?: string; partial?: boolean;
}) {
  return (
    <Panel title={title}>
      <Link href={href} className="block hover:underline">
        {value === undefined ? <span className="text-sm text-ink-muted">{error ? 'Unavailable' : 'Loading…'}</span> : <>
          <span className={`text-2xl ${warn ? 'text-warn' : 'text-ink'}`}>{value}</span>
          <span className="ml-2 text-sm text-ink-muted">{sub}</span>
          {error && <span className="block text-xs text-warn"><span aria-hidden="true">! </span>Stale · last updated {relative(updatedAt)}</span>}
          {partial && <span className="block text-xs text-warn"><span aria-hidden="true">! </span>Partial · some sources unavailable</span>}
        </>}
      </Link>
    </Panel>
  );
}

export default function OverviewPage() {
  const { agents, errors, history, updatedAt } = useRoster();
  const rosterFailed = errors.some(e => e.source === 'roster');
  const approvals = useApprovals<PendingApproval>();
  const backlog = usePollState<{ status: string }[]>('/api/backlog', 10000);
  const infra = usePollState<InfraData>('/api/infra', 30000);
  const { data: activity, error: activityError } = usePollState<ActivityItem[]>('/api/activity', 10000);

  const sorted = useMemo(() => sortByTeam(agents ?? []), [agents]);
  const running = sorted.filter(a => a.status === 'running').length;
  const attention = sorted.filter(a => a.status === 'error' || a.status === 'unknown').length;
  const pending = approvals.items; // the endpoint only returns open items
  const open = Array.isArray(backlog.data) ? backlog.data.filter(i => i.status === 'backlog').length : undefined;
  const services = Array.isArray(infra.data?.services) ? infra.data.services : undefined;
  const down = services?.filter(s => !s.ok).length ?? 0;
  const names = new Map((agents ?? []).map(a => [agentKey(a), a.name]));
  const tail = Array.isArray(activity) ? activity.slice(0, 10) : null;

  return (
    <>
      <PageHeader title="Overview" subtitle="Agents, pending decisions and recent activity." />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Meter title="agents" value={updatedAt ? `${running}/${sorted.length}` : undefined} error={rosterFailed} updatedAt={updatedAt}
            partial={!rosterFailed && errors.length > 0} sub={attention ? `running · ${attention} need attention` : 'running'} href="/agents" warn={attention > 0} />
          <Meter title="approvals" value={approvals.loaded ? approvals.count : undefined} error={approvals.error} updatedAt={approvals.updatedAt}
            sub="pending" href="/approvals" warn={approvals.count > 0} />
          <Meter title="backlog" value={open} error={backlog.error || backlog.data !== null && open === undefined} updatedAt={backlog.updatedAt} sub="open" href="/work" />
          <Meter title="infra" value={services ? `${services.length - down}/${services.length}` : undefined}
            error={infra.error || infra.data !== null && !services} updatedAt={infra.updatedAt} sub={down ? `up · ${down} down` : 'up'} href="/infra" warn={down > 0} />
        </div>

        <PlanLimitsPanel />

        <AgentRoster agents={sorted} loading={agents === null} errors={errors} history={history} activity={activity} variant="compact" />

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
          <Panel title="pending approvals" right={<Link href="/approvals" className="hover:text-ink">view all</Link>}>
            {approvals.error && <ErrorNote>Could not refresh approvals.{approvals.loaded ? ' Showing the last queue.' : ''}</ErrorNote>}
            {!approvals.loaded && !approvals.error && <p className="text-sm text-ink-muted">Loading approvals…</p>}
            {pending.length === 0 ? (approvals.error || !approvals.loaded ? null : <p className="text-sm text-ink-muted">Nothing waiting.</p>) : (
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-y-1 text-sm">
                {pending.slice(0, 5).map(a => (
                  <li key={a.id}>
                    <Link href={`/approvals?request=${encodeURIComponent(a.id)}`} className="flex gap-3 px-1 py-0.5 [overflow-wrap:anywhere] hover:bg-surface-raised">
                      <span className="w-16 shrink-0 text-warn">{a.level ?? 'info'}</span>
                      <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:gap-3">
                        <span className="min-w-0 flex-1">{a.title}</span>
                        <span className="text-ink-faint sm:max-w-[45%]">{a.source ?? ''} {relative(a.ts)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="activity" right={<Link href="/activity" className="hover:text-ink">view all</Link>}>
            {activityError && <ErrorNote>Could not load activity.</ErrorNote>}
            {tail === null ? (activityError ? null : <Spinner label="Loading activity" />) : tail.length === 0 ? <p className="text-sm text-ink-muted">No activity yet.</p> : (
              <DataTable caption="Latest activity" rows={tail} rowKey={i => i.id} columns={[
                { key: 'time', header: 'Time', render: i => <span className="text-ink-faint">{relative(i.timestamp)}</span> },
                { key: 'agent', header: 'Agent', render: i => names.get(i.agent) ?? i.agent },
                { key: 'what', header: 'What', render: i => <span className="inline-block max-w-[34ch] truncate align-bottom" title={i.detail || i.action}>{i.action || i.detail || '—'}</span> },
                { key: 'status', header: 'Status', render: i => <StatusGlyph status={i.status ?? 'done'} /> },
              ]} />
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
