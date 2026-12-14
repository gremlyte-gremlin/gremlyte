'use client';

import { useEffect, useRef, useState } from 'react';
import { agentKey, useRoster } from '@/lib/use-roster';
import { relative } from '@/lib/time';
import { usePollState } from '@/lib/use-poll';
import { ActionRow, Btn, Choice, DataTable, ErrorNote, Facts, Field, isTypingTarget, Note, PageHeader, Panel, SelectField, Stack, StatusGlyph } from '@/components/tui';
import type { ActivityItem } from '@/components/agent-table';

type Event = ActivityItem & { model?: string; consequential: boolean };
const PAGE_SIZE = 100;

export default function ActivityPage() {
  const [query, setQuery] = useState('');
  const [agent, setAgent] = useState('');
  const [changed, setChanged] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { data, error } = usePollState<Event[]>('/api/activity', 10000);
  const items = Array.isArray(data) ? data : [];
  const { agents } = useRoster();
  const names = new Map(agents?.map(a => [agentKey(a), a.name]));
  const name = (id: string) => names.get(id) ?? (id || 'Unknown agent');
  const term = query.trim().toLowerCase();
  const choices = [...new Set(items.map(i => i.agent).filter(Boolean).concat(agent || []))]
    .filter(id => id === agent || `${name(id)} ${id}`.toLowerCase().includes(term))
    .sort((a, b) => name(a).localeCompare(name(b)))
    .map(value => ({ value, label: names.has(value) && names.get(value) !== value ? `${name(value)} (${value})` : name(value) }));
  const filtered = items.filter(i => (!agent || i.agent === agent) && (!changed || i.consequential));
  const visible = filtered.slice(0, limit);
  const event = visible.find(i => i.id === selected);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || isTypingTarget(e.target)) return;
      e.preventDefault(); search.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const resetView = () => { setLimit(PAGE_SIZE); setSelected(undefined); };
  const close = () => { setSelected(undefined); (trigger.current?.isConnected ? trigger.current : search.current)?.focus(); };

  const detail = event && (
    <div id="activity-detail" ref={drawer} tabIndex={-1} role="group" aria-label="Event details" onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    }}>
      <Panel title="Event details" rightAction right={<Btn touch onClick={close}>Close</Btn>}>
        <Facts items={[
          ['Agent', name(event.agent)], ['Time (UTC)', <time key="time" dateTime={event.timestamp}>{event.timestamp}</time>],
          ['Status', <StatusGlyph key="status" status={event.status ?? 'unknown'} />], ['Action', event.action ?? 'Routine check'],
          ['Detail', <span key="detail" className="whitespace-pre-wrap">{event.detail || 'No additional details.'}</span>],
          ['Changed something', event.consequential ? 'Yes' : 'No'], ...(event.model ? [['Model', event.model] as [string, string]] : []),
        ]} />
      </Panel>
    </div>
  );

  return <Stack>
    <PageHeader title="Activity" subtitle="Review agent actions and their outcomes." />
    <Panel title="Filters">
      <Stack>
        <Field ref={search} type="search" label="Search agents" aria-keyshortcuts="/" value={query} onChange={e => setQuery(e.target.value)} />
        <SelectField label="Filter by agent" value={agent} onChange={e => { setAgent(e.target.value); resetView(); }}
          options={[{ label: 'All agents', value: '' }, ...choices]} />
        {term && !choices.length && <Note>No agents match this search.</Note>}
        <ActionRow>
          <Choice checked={changed} onChange={e => { setChanged(e.target.checked); resetView(); }}>Only events that changed something</Choice>
          <Btn touch disabled={!query && !agent && !changed} onClick={() => { setQuery(''); setAgent(''); setChanged(false); resetView(); }}>Reset filters</Btn>
        </ActionRow>
      </Stack>
    </Panel>
    <Panel title="Log" right={data && `${filtered.length} events`}>
      {error && <ErrorNote>Could not load activity{data ? '; showing the last log' : ''}. Retrying automatically.</ErrorNote>}
      {!data && !error && <Note>Loading activity…</Note>}
      {data && !filtered.length && <Note>{agent || changed ? 'No activity matches these filters.' : 'No activity reported yet.'}</Note>}
      {visible.length > 0 && <>
        <DataTable caption="Agent activity" rows={visible} rowKey={i => i.id} subtleSelection
          selected={visible.findIndex(i => i.id === selected)} selectedDetail={detail} columns={[
            { key: 'time', header: 'Time', wrap: true, render: i => <time dateTime={i.timestamp}>{relative(i.timestamp)}</time> },
            { key: 'agent', header: 'Agent / inspect', wrap: true, render: i => <Btn touch className="whitespace-normal break-all text-left" aria-label={`Inspect ${name(i.agent)} event at ${i.timestamp}`}
              aria-expanded={selected === i.id} aria-controls={selected === i.id ? 'activity-detail' : undefined} onClick={e => {
                trigger.current = e.currentTarget; setSelected(i.id); requestAnimationFrame(() => drawer.current?.focus());
              }}>{name(i.agent)}</Btn> },
            { key: 'action', header: 'Action', wideOnly: true, wrap: true, render: i => i.action || 'Routine check' },
            { key: 'status', header: 'Status', render: i => <StatusGlyph status={i.status ?? 'unknown'} plainLabel /> },
          ]} />
        <ActionRow><Note>Showing {visible.length} of {filtered.length}</Note>
          {filtered.length > visible.length && <Btn tone="accent" onClick={() => setLimit(n => n + PAGE_SIZE)}>Load more</Btn>}
        </ActionRow>
      </>}
    </Panel>
  </Stack>;
}
