'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { RosterAgent } from '@/lib/connectors/types';
import { agentIndex, agentKey } from '@/lib/use-roster';
import { relative } from '@/lib/time';
import { AgentTag, Btn, DataTable, Note, Panel, Spinner, StatusGlyph, StatusStrip, teamColor, useListNav, type Column } from '@/components/tui';

export interface ActivityItem { id: string; agent: string; action?: string; detail?: string; status?: string; timestamp: string }

const agentColor = (a: RosterAgent) => teamColor(a.color);

const statusLabel = (a: RosterAgent) => a.rawStatus ? a.rawStatus.toLowerCase().replaceAll('_', ' ') : undefined;

function Clip({ text, muted }: { text?: string; muted?: boolean }) {
  return text ? <span className={muted ? 'block truncate text-ink-muted' : 'block truncate'} title={text}>{text}</span>
    : <span className="text-ink-muted">—</span>;
}

type RosterProps = {
  agents: RosterAgent[]; history: Record<string, (string | null)[]>; variant: 'compact' | 'full';
};

export function AgentRoster({ agents, history, variant, activity, errors, loading, agentId }: RosterProps & {
  activity?: ActivityItem[] | null; errors: { source: string; error: string }[]; loading: boolean; agentId?: string | null;
}) {
  const roster = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const controls = useRef(new Map<string, HTMLButtonElement>());
  const inspectorId = useId();
  const [inspectedId, setInspectedId] = useState<string | null>();
  const inspected = inspectedId === undefined ? agentId : inspectedId;
  const selectedIndex = agentIndex(agents, inspected);
  const selected = agents[selectedIndex];
  const focusRow = (i: number) => controls.current.get(agents[i]?.id)?.focus();
  const { index, setIndex } = useListNav(agents.length, undefined, Math.max(0, selectedIndex), { ref: roster, onMove: focusRow });
  const open = (i: number) => {
    setIndex(i);
    setInspectedId(agents[i].id);
    requestAnimationFrame(() => drawer.current?.focus());
  };
  const close = () => {
    setInspectedId(null);
    const control = controls.current.get(agents[selectedIndex >= 0 ? selectedIndex : index]?.id);
    (control ?? roster.current)?.focus();
  };
  return <div className={inspected
    ? 'grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]'
    : 'grid grid-cols-[minmax(0,1fr)] gap-4'}>
    <Panel title={variant === 'compact' ? 'roster' : 'agents'} right={agents.length ? 'j/k move · Enter inspect' : undefined}>
      <div ref={roster} tabIndex={-1}>
        {loading ? <Spinner label="Loading agents" /> : agents.length ?
          <AgentTable agents={agents} history={history} variant={variant} selected={selectedIndex} onSelect={open}
            onFocusRow={setIndex} inspectorId={inspectorId} register={(id, node) => {
              if (node) controls.current.set(id, node); else controls.current.delete(id);
            }} /> : !errors.length && <Note>No agents reported.</Note>}
        {errors.map(e => <p key={`${e.source}:${e.error}`} className="mt-2 text-sm text-warn [overflow-wrap:anywhere]">{e.source}: {e.error}</p>)}
      </div>
    </Panel>
    {inspected && <section id={inspectorId} ref={drawer} tabIndex={-1} aria-label={`Inspector: ${selected?.name ?? inspected}`} className="min-w-0"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}>
      <Panel title="inspector" right={<Btn onClick={close}>Close</Btn>}>
        <div role="status">{!selected && <Note>{loading ? 'Loading agent…' : `Agent ${inspected} is no longer in the roster.`}</Note>}</div>
        {selected && <AgentInspector agent={selected} buckets={history[selected.id]} activity={Array.isArray(activity) ? activity : null} />}
      </Panel>
    </section>}
  </div>;
}

function AgentTable({ agents, history, variant, selected, onSelect, onFocusRow, inspectorId, register }: RosterProps & {
  selected: number; onSelect: (index: number) => void; onFocusRow: (index: number) => void; inspectorId: string;
  register: (id: string, node: HTMLButtonElement | null) => void;
}) {
  const indexes = new Map(agents.map((a, i) => [a.id, i]));

  // The visible unsized column fills the rest: Name on mobile, Task on desktop.
  const columns: Column<RosterAgent>[] = [
    { key: 'status', header: 'Status', widthClass: 'w-24 md:w-28', render: a =>
      <StatusGlyph status={a.status} label={statusLabel(a)} plainLabel labelLayout="truncate" /> },
    { key: 'name', header: 'Name', widthClass: 'md:w-[18%]', render: a => {
      const i = indexes.get(a.id)!;
      const expanded = selected === i;
      return <button type="button" ref={node => register(a.id, node)} onFocus={() => onFocusRow(i)} onClick={() => onSelect(i)}
        aria-expanded={expanded} aria-controls={expanded ? inspectorId : undefined}
        className="inline-flex min-h-8 max-w-full items-center gap-1.5 px-1 text-left text-ink underline underline-offset-2 focus-visible:-outline-offset-2">
        <span aria-hidden="true" className={expanded ? 'shrink-0 text-ink' : 'invisible shrink-0'}>▸</span>
        <span className="min-w-0 truncate" title={a.name}>{a.name}</span>
      </button>;
    } },
    ...(variant === 'full' ? [
      { key: 'team', header: 'Group', wideOnly: true, widthClass: 'w-[10%]', render: (a: RosterAgent) => <Clip text={a.team} muted /> },
      { key: 'role', header: 'Role', wideOnly: true, widthClass: 'w-[14%]', render: (a: RosterAgent) => <Clip text={a.role} /> },
    ] : []),
    { key: 'task', header: 'Task', wideOnly: true, render: a => <Clip text={a.task} /> },
    ...(variant === 'full' ? [
      { key: 'h24', header: '24h', wideOnly: true, widthClass: 'w-[15%]', render: (a: RosterAgent) => <StatusStrip buckets={history[a.id] ?? Array(24).fill(null)} /> },
    ] : []),
    { key: 'signal', header: 'Last signal', align: 'right', widthClass: 'w-28 md:w-32', render: a =>
      <time className="block truncate text-ink-muted" dateTime={a.lastSignal} title={a.lastSignal}>{relative(a.lastSignal)}</time> },
  ];

  const groups: { team: string; color?: number; rows: RosterAgent[]; offset: number }[] = [];
  agents.forEach((a, i) => {
    const g = groups[groups.length - 1];
    if (g && g.team === a.team) g.rows.push(a);
    else groups.push({ team: a.team, color: a.color, rows: [a], offset: i });
  });

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      {groups.map(g => (
        <div key={g.team} className="min-w-0">
          <h3 className="mb-1 flex items-center gap-2 px-2 text-xs uppercase tracking-wide text-ink-muted [overflow-wrap:anywhere]">
            <span aria-hidden="true" style={{ color: teamColor(g.color) }}>■</span>{g.team}<span className="text-ink-faint">{g.rows.length}</span>
          </h3>
          <DataTable fixedLayout caption={`${g.team} agents`} columns={columns} rows={g.rows} rowKey={a => a.id}
            subtleSelection selected={selected - g.offset} onSelect={i => onSelect(g.offset + i)} />
        </div>
      ))}
    </div>
  );
}

function AgentInspector({ agent, buckets, activity }: { agent: RosterAgent; buckets?: (string | null)[]; activity?: ActivityItem[] | null }) {
  const pathname = usePathname();
  const mine = (activity ?? []).filter(i => i.agent === agentKey(agent)).slice(0, 5);
  const href = agent.href;
  const sameAgent = pathname === '/agents' && href?.startsWith('/agents?') && !href.includes('#')
    && new URLSearchParams(href.slice('/agents?'.length)).get('agent') === agent.id;
  const Open = !href || sameAgent || href === pathname ? null : href.startsWith('/')
    ? <Link href={href} className="text-accent-text underline underline-offset-4">Open</Link>
    : <a href={href} rel="noopener noreferrer" className="text-accent-text underline underline-offset-4">Open</a>;
  return (
    <>
      <h3 className="flex items-center gap-2 text-lg [overflow-wrap:anywhere]"><AgentTag code={agent.tag ?? agent.name} color={agentColor(agent)} />{agent.name}</h3>
      {agent.role && <p className="mb-3 text-sm text-ink-muted">{agent.role}</p>}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-ink-muted">status</dt><dd><StatusGlyph status={agent.status} label={statusLabel(agent)} labelLayout="wrap" /></dd>
        <dt className="text-ink-muted">group</dt><dd className="[overflow-wrap:anywhere]">{agent.team}</dd>
        <dt className="text-ink-muted">task</dt><dd className="[overflow-wrap:anywhere]">{agent.task ?? <span className="text-ink-faint">none reported</span>}</dd>
        <dt className="text-ink-muted">signal</dt><dd title={agent.lastSignal}>{relative(agent.lastSignal)}</dd>
        {Open && <><dt className="text-ink-muted">link</dt><dd>{Open}</dd></>}
      </dl>
      <div className="mt-3"><StatusStrip buckets={buckets ?? Array(24).fill(null)} explain /></div>
      <h4 className="mb-1 mt-4 text-xs uppercase tracking-wide text-ink-faint">Recent activity</h4>
      {activity === null || activity === undefined ? <p className="text-sm text-ink-muted">Loading…</p>
        : mine.length === 0 ? <p className="text-sm text-ink-faint">No recent activity.</p>
        : <ul className="grid gap-1 text-sm">{mine.map(i => (
          <li key={i.id} className="flex gap-3"><span className="w-24 shrink-0 text-ink-faint">{relative(i.timestamp)}</span>
            <span className="[overflow-wrap:anywhere]">{i.detail || i.action || <span className="text-ink-faint">routine check</span>}</span></li>
        ))}</ul>}
    </>
  );
}
