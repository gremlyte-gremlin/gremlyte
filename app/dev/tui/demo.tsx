'use client';

import { useState } from 'react';
import { AgentTag, BlockBar, Btn, DataTable, FilterTabs, PageHeader, Panel, Spinner, StatusGlyph, StatusStrip, tuiInput, tuiSelect, teamColor, useListNav } from '@/components/tui';

const rows = [
  { name: 'alpha', status: 'RUNNING', tasks: 12 }, { name: 'bravo', status: 'idle', tasks: 3 },
  { name: 'charlie', status: 'WAITING', tasks: 7 }, { name: 'delta', status: 'failed', tasks: 0 },
];

export function DevTuiDemo() {
  const { index, setIndex } = useListNav(rows.length);
  const [filter, setFilter] = useState('all');
  return (
    <>
      <PageHeader title="TUI primitives" subtitle="Dev-only demo route" right={<Btn tone="accent">refresh</Btn>} />
      <div className="grid gap-5">
        <Panel title="DataTable + useListNav" right="j/k g/G">
          <DataTable caption="Agents" rows={rows} rowKey={r => r.name} selected={index} onSelect={setIndex} columns={[
            { key: 'name', header: 'Agent', render: r => <><AgentTag code={r.name} color={teamColor(rows.indexOf(r) + 1)} /> {r.name}</> },
            { key: 'status', header: 'Status', render: r => <StatusGlyph status={r.status} /> },
            { key: 'tasks', header: 'Tasks', align: 'right' },
          ]} />
        </Panel>
        <Panel title="Status">
          <div className="flex flex-wrap gap-x-5">
            {['running', 'idle', 'pending', 'error', 'stale', 'paused', 'done'].map(s => <StatusGlyph key={s} status={s} />)}
          </div>
        </Panel>
        <Panel title="Controls">
          <div className="flex flex-wrap items-center gap-3">
            <Btn>default</Btn><Btn tone="accent">accent</Btn><Btn tone="good">good</Btn><Btn tone="crit">crit</Btn><Btn disabled>disabled</Btn>
            <input className={tuiInput} placeholder="input" aria-label="Demo input" />
            <select className={tuiSelect} aria-label="Demo select"><option>one</option><option>two</option></select>
          </div>
          <div className="mt-3"><FilterTabs value={filter} onChange={setFilter}
            options={[{ value: 'all', label: 'all', count: 4 }, { value: 'alpha', label: 'alpha' }, { value: 'bravo', label: 'bravo' }]} /></div>
        </Panel>
        <Panel title="Bars, strip, spinner">
          <div className="grid gap-2">
            <div><BlockBar value={37} max={100} width={20} /> 37%</div>
            <StatusStrip buckets={Array.from({ length: 24 }, (_, i) => (i % 7 === 0 ? null : i % 5 === 0 ? 'ERROR' : i % 3 === 0 ? 'RUNNING' : 'IDLE'))} />
            <div><Spinner /> working</div>
          </div>
        </Panel>
      </div>
    </>
  );
}
