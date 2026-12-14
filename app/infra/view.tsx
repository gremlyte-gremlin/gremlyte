'use client';

import { useRef, useState } from 'react';
import { useAccessRole } from '@/components/access';
import { Btn, BtnLink, ErrorNote, Facts, Note, PageHeader, Panel, ServiceTerminal, Stack } from '@/components/tui';
import { settingsHref } from '@/lib/settings-view';
import { relative } from '@/lib/time';
import { usePollState } from '@/lib/use-poll';
import { serviceIndex, type ServiceStatus } from '@/lib/infra-selection';

interface InfraData { services: ServiceStatus[]; checkedAt: string }

export default function InfraPage() {
  const role = useAccessRole();
  const { data, error } = usePollState<InfraData>('/api/infra', 15000);
  const [selected, setSelected] = useState<string>();
  const detail = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const services = [...(data?.services ?? [])].sort((a, b) => Number(a.ok) - Number(b.ok));
  const down = services.filter(s => !s.ok).length;
  const index = serviceIndex(services, selected);
  const service = services[index];
  const close = () => { setSelected(undefined); (trigger.current?.isConnected ? trigger.current : list.current)?.focus(); };

  return <Stack>
    <PageHeader title="Infra" subtitle="Review service health and response times." />
    <Panel title="Services">
      <div ref={list} tabIndex={-1} aria-label="Services">
        <Stack>
          {error && <ErrorNote>Could not refresh service health.{data ? ' Showing the last check.' : ''} Retrying automatically.</ErrorNote>}
          {!data && !error && <Note>Checking services…</Note>}
          {data && <Note><time dateTime={data.checkedAt}>{error ? 'Stale · last checked' : 'Checked'} {relative(data.checkedAt)}</time></Note>}
          {data && !services.length && <>
            <Note>{error ? 'No services were configured at the last successful check.' : 'No services configured.'}{role !== 'admin' && ' Ask your dashboard administrator to add a service in Settings.'}</Note>
            {role === 'admin' && <div><BtnLink href={settingsHref('infra', { mode: 'add' })} tone="accent">Add service in Settings</BtnLink></div>}
          </>}
          {services.length > 0 && <>
            <p role="status" className="text-sm">{down ? `${down} of ${services.length} services down` : `All ${services.length} services online`}</p>
            <ul aria-label="Service health" className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] justify-items-center gap-x-4 gap-y-6">
              {services.map(s => <li key={s.id}>
                <button type="button" aria-expanded={s.id === selected} aria-controls={s.id === selected ? 'service-detail' : undefined}
                  aria-label={`${s.name}: ${s.ok ? `online, ${s.ms} ms` : 'offline'}. Show details`}
                  className={`p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${s.id === selected ? 'bg-surface-raised' : 'hover:bg-surface-raised'}`}
                  onClick={e => { trigger.current = e.currentTarget; setSelected(s.id); requestAnimationFrame(() => detail.current?.focus()); }}>
                  <ServiceTerminal {...s} />
                </button>
              </li>)}
            </ul>
          </>}
        </Stack>
      </div>
    </Panel>
    {selected && <Panel title="Service details" rightAction right={<Btn touch onClick={close}>Close</Btn>}>
      <div id="service-detail" ref={detail} tabIndex={-1} role="group" aria-label="Service details" onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
      }}>
        <div role="status">{!service && <Note>The selected service is no longer configured.</Note>}</div>
        {service && <Stack>
          <Facts items={[
            ['Service', service.name], ['Health', service.ok ? 'Online' : 'Offline'],
            ['Latency', service.ok ? `${service.ms} ms` : 'Unavailable'], ['Last checked (UTC)', data?.checkedAt],
          ]} />
        </Stack>}
      </div>
    </Panel>}
  </Stack>;
}
