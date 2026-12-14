'use client';

import { ActionRow, BtnLink, CellPreview, Facts, Field, Note, OriginTag, StatusGlyph } from '@/components/tui';
import { SettingsConfirm, SettingsForm, SettingsList, useSettingsAction, useSettingsView } from '@/components/settings-detail';
import type { InfraCheck } from '@/lib/connectors/config';
import type { ServiceStatus } from '@/lib/infra';
import { usePollState } from '@/lib/use-poll';

const ACTION = '/api/admin/infra';
const rowKey = (item: InfraCheck) => item.id ?? item.name;

function Fields({ item }: { item?: InfraCheck }) {
  return <>
    <Field label="Service name" name="name" required maxLength={40} defaultValue={item?.name} />
    <Field label="Health URL" name="url" type="url" required maxLength={2048} defaultValue={item?.url} />
  </>;
}

export function InfraSettings({ checks }: { checks: InfraCheck[] }) {
  const view = useSettingsView('infra');
  const mutation = useSettingsAction(view);
  const { data, error } = usePollState<{ services: ServiceStatus[] }>('/api/infra', 15_000);
  const health = (item: InfraCheck) => {
    const status = data?.services.find(s => s.name === item.name);
    return status
      ? <StatusGlyph status={status.ok ? 'done' : 'error'} label={status.ok ? 'Up' : 'Down'} />
      : <StatusGlyph status={error ? 'unknown' : 'pending'} label={error ? 'Unavailable' : 'Checking'} />;
  };

  return <SettingsList view={view} title="Infra" caption="Infra services" rows={checks} rowKey={rowKey}
    name={item => item.name} nameAfter={1} columns={[
      { key: 'status', header: 'Health', render: health },
      { key: 'url', header: 'URL', wideOnly: true, render: item => <CellPreview text={item.url} /> },
      { key: 'origin', header: 'Origin', wideOnly: true, render: item => <OriginTag origin={item.origin} /> },
    ]}
    addLabel="service" empty="No custom health checks yet."
    intro="Built-in probes are automatic. Add an HTTP health endpoint to monitor another service."
    message={mutation.message} locked={mutation.busy}
    add={<SettingsForm key="add" action={ACTION} busy={mutation.busy} cancel={view.href()} label="Add service"
      submit={mutation.submit(() => ({ next: view.href(), message: 'Service added.', refresh: true }))}>
      <Fields />
    </SettingsForm>}
    detail={item => {
      const row = rowKey(item);
      const read = view.href({ row });
      const editable = item.origin === 'ui';
      if (editable && view.mode === 'edit') return <SettingsForm key={row} action={ACTION} busy={mutation.busy} cancel={read}
        submit={mutation.submit(() => ({ next: read, message: 'Service saved.', refresh: true }))}>
        <input type="hidden" name="action" value="update" /><input type="hidden" name="id" value={item.id} />
        <Fields item={item} />
      </SettingsForm>;
      if (editable && view.mode === 'remove') return <SettingsConfirm key={row} action={ACTION} busy={mutation.busy} cancel={read}
        prompt={`Remove ${item.name}? This stops its health checks.`} label="Confirm remove"
        submit={mutation.submit(() => ({ next: view.href(), message: `Removed ${item.name}.`, refresh: true }))}>
        <input type="hidden" name="action" value="delete" /><input type="hidden" name="id" value={item.id} />
      </SettingsConfirm>;
      return <>
        <Facts items={[['Health', health(item)], ['URL', item.url], ['Origin', <OriginTag key="origin" origin={item.origin} />]]} />
        {!editable && <Note>Managed by {item.origin === 'file' ? 'yaml' : 'env'}; edit there. This service is read-only.</Note>}
        {editable && !mutation.busy && <ActionRow>
          <BtnLink href={view.href({ row, mode: 'edit' })}>Edit</BtnLink>
          <BtnLink tone="crit" href={view.href({ row, mode: 'remove' })}>Remove</BtnLink>
        </ActionRow>}
      </>;
    }} />;
}
