'use client';

import { useId, useState, useSyncExternalStore } from 'react';
import { ActionRow, Btn, BtnLink, CellPreview, Choice, Disclosure, Facts, Field, Note, OriginTag, SelectField, Stack, StatusGlyph, TeamColorField, TextField } from '@/components/tui';
import { SettingsConfirm, SettingsDrawer, SettingsFeedback, SettingsForm, SettingsList, useSettingsAction, useSettingsView } from '@/components/settings-detail';
import type { SourceView } from '@/lib/managed-config';
import { agentPrompt } from '@/lib/agent-prompt';
import { AGENT_PAYLOADS, PRESETS } from '@/lib/source-options';
import { useRoster } from '@/lib/use-roster';
import { relative } from '@/lib/time';

const SOURCES = '/api/admin/sources';
const PAYLOADS = ['agents', 'activity', 'approvals', 'tasks', 'limits'] as const;
type Issued = { id: string; name: string; token: string; accepts: readonly string[]; issuedAt: string };
type View = ReturnType<typeof useSettingsView>;
type Mutation = ReturnType<typeof useSettingsAction>;

const subscribeOrigin = () => () => {};
const browserOrigin = () => window.location.origin;
const serverOrigin = () => '';

function McpSetup({ token }: { token?: string }) {
  // Use the public origin as seen by the browser, including behind a reverse proxy.
  const origin = useSyncExternalStore(subscribeOrigin, browserOrigin, serverOrigin);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const url = `${origin}/mcp`;
  const header = `Bearer ${token ?? '<your token>'}`;
  const snippets = [
    // Keep the token out of shell history: the shell expands $GREMLYTE_TOKEN when the command runs.
    ['Claude Code', `claude mcp add --scope user --transport http gremlyte ${url} --header "Authorization: Bearer $GREMLYTE_TOKEN"`, 3],
    ['Cursor · mcp.json', JSON.stringify({ mcpServers: { gremlyte: { url, headers: { Authorization: header } } } }, null, 2), 10],
    ['Codex · config.toml', `[mcp_servers.gremlyte]\nurl = ${JSON.stringify(url)}\nbearer_token_env_var = "GREMLYTE_TOKEN"`, 4],
  ] as const;
  return <Disclosure title="Set up MCP by hand">
    <Stack>
      <Note>Add to your agent using the MCP URL and one of the configurations below.</Note>
      <Note>Claude Code and Codex read the token from a GREMLYTE_TOKEN environment variable, so it stays out of shell history. Set it in your shell profile or secrets manager first.</Note>
      <Note>{token ? 'The Cursor example contains your new token. Keep that file out of shared folders and source control.'
        : 'In the Cursor example, replace <your token> with this source’s token. If you lost it, rotate it where the source is managed.'}</Note>
      <Note>Enable approvals to request and check approvals, agents to report status, and activity to log activity.</Note>
      {origin && <>
        <Field label="MCP URL" value={url} readOnly onFocus={e => e.currentTarget.select()} />
        {snippets.map(([label, value, rows]) => <div key={label}>
          <TextField label={label} aria-label={label} value={value} readOnly rows={rows} spellCheck={false} onFocus={e => e.currentTarget.select()} />
          <ActionRow><Btn touch onClick={async () => {
            try { await navigator.clipboard.writeText(value); setMessage({ text: `${label} configuration copied.` }); }
            catch { setMessage({ text: 'Could not copy. Select the configuration and copy it manually.', error: true }); }
          }}>Copy {label.split(' · ')[0]}</Btn></ActionRow>
        </div>)}
      </>}
      <SettingsFeedback message={message} />
    </Stack>
  </Disclosure>;
}

function AwaitingAgent({ issued }: { issued: Issued }) {
  const { agents } = useRoster();
  // Both times come from the server, so an earlier agent's report never counts.
  const connected = !!agents?.some(a => a.source === issued.id && (a.lastSignal ?? '') > issued.issuedAt);
  return <div role="status"><StatusGlyph status={connected ? 'done' : 'pending'}
    label={connected ? `${issued.name} is connected` : 'Waiting for the first report…'} /></div>;
}

function KeyReceipt({ issued, onDismiss }: { issued: Issued; onDismiss: () => void }) {
  const origin = useSyncExternalStore(subscribeOrigin, browserOrigin, serverOrigin);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  // A limits-only key is for the reporter script, not for an agent.
  const forAgent = issued.accepts.some(p => p !== 'limits');
  const value = forAgent ? agentPrompt({ ...issued, origin }) : issued.token;
  const what = forAgent ? 'prompt' : 'key';
  return <SettingsDrawer title={forAgent ? `Connect ${issued.name}` : 'New key'} receipt>
    <h2>{forAgent ? 'Paste this prompt into your agent. It does the rest.' : 'Copy this key now.'}</h2>
    <Note>It contains a private key and won&apos;t be shown again. The key can send updates and approval requests, but can&apos;t approve anything. You can replace it at any time.</Note>
    {forAgent && /^https?:\/\/(localhost|127\.|\[::1\])/.test(origin) &&
      <Note>This prompt uses {origin}, which only works for agents on this computer. For agents elsewhere, open Gremlyte at its network address and create the key there.</Note>}
    <TextField label={forAgent ? 'Setup prompt' : 'Key'} value={value} readOnly rows={forAgent ? 14 : 2} spellCheck={false} autoComplete="off"
      onFocus={e => e.currentTarget.select()} />
    <ActionRow>
      <Btn tone="accent" touch onClick={async () => {
        try { await navigator.clipboard.writeText(value); setMessage({ text: `Copied the ${what}.` }); }
        catch { setMessage({ text: `Could not copy. Select the ${what} and copy it manually.`, error: true }); }
      }}>Copy {what}</Btn>
      <Btn touch onClick={onDismiss}>Done</Btn>
    </ActionRow>
    <SettingsFeedback message={message} />
    {issued.accepts.includes('agents') && <AwaitingAgent issued={issued} />}
    {forAgent && <McpSetup token={issued.token} />}
  </SettingsDrawer>;
}

function GroupField({ value }: { value?: string }) {
  const { agents } = useRoster();
  const id = useId();
  return <>
    <Field label="Group (optional)" name="team" maxLength={64} defaultValue={value} list={id} placeholder="Ungrouped" autoComplete="off"
      help="Agents in the same group are listed together. Pick one or type a new name." />
    <datalist id={id}>{[...new Set(agents?.map(a => a.team))].map(team => <option key={team} value={team} />)}</datalist>
  </>;
}

function SecretField({ label, name, stored }: { label: string; name: string; stored?: boolean }) {
  return <Field label={stored ? `${label} •••• — replace (optional)` : label} name={name} type="password"
    autoComplete="new-password" maxLength={4096} />;
}

function SourceFields({ source }: { source?: SourceView }) {
  return <>
    <input type="hidden" name="kind" value="ingest" />
    <Field label="Source name" name="name" required maxLength={64} defaultValue={source?.name} />
    <SelectField label="Preset" name="preset" defaultValue={source?.preset ?? 'Custom'}
      options={PRESETS.map(p => ({ value: p, label: p }))} />
    <GroupField value={source?.team === source?.name ? undefined : source?.team} />
    <TeamColorField value={source?.color} />
    <fieldset>
      <legend>Accept these payloads</legend>
      <ActionRow>{PAYLOADS.map(p => <Choice key={p} name={p} defaultChecked={source?.accepts?.includes(p) ?? (p === 'agents' || p === 'activity')}>
        {p[0].toUpperCase() + p.slice(1)}
      </Choice>)}</ActionRow>
    </fieldset>
    <Disclosure title="Advanced: approval callback">
      <Stack>
        <Note>Optional POST to your service when a user confirms an approval decision. Use a fixed host. The path can include {'{id}'} and {'{action}'}.</Note>
        <Field label="Callback URL" name="callbackUrl" type="url" maxLength={2048} defaultValue={source?.callbackUrl} />
        <Field label="Callback timeout (seconds)" name="callbackTimeoutSeconds" type="number" min={5} max={300} step={1} required
          defaultValue={source?.callbackTimeoutSeconds ?? 5}
          help="Raise this if your callback does the work before answering (for example publishing a post)." />
        <SecretField label="Callback bearer" name="callbackBearer" stored={source?.hasBearer} />
        {source?.hasBearer && <Choice name="clearBearer">Remove stored callback bearer</Choice>}
      </Stack>
    </Disclosure>
  </>;
}

function AddSourceFlow({ setup, view, mutation, onIssue }: { setup?: boolean; view: View; mutation: Mutation; onIssue: (issued: Issued) => void }) {
  const issue = mutation.submit((result, fields) => {
    if (!result.id || !result.token || !result.issuedAt) throw new Error('No key was returned. Rotate the key from Settings.');
    onIssue({ id: result.id, name: String(fields.name).trim(), token: result.token, accepts: PAYLOADS.filter(p => p in fields), issuedAt: result.issuedAt });
    return { refresh: true };
  });
  if (view.kind !== 'ingest') return <>
    <SettingsForm action={SOURCES} busy={mutation.busy} label="Create key" submit={issue}>
      <input type="hidden" name="from" value={setup ? 'setup' : 'settings'} />
      <input type="hidden" name="kind" value="ingest" />
      {AGENT_PAYLOADS.map(p => <input key={p} type="hidden" name={p} value="on" />)}
      <Field label="Agent name" name="name" required maxLength={64} placeholder="Claude Code"
        help="You'll get a prompt to paste into your agent. It sets itself up." />
      <GroupField />
    </SettingsForm>
    <Disclosure title="Advanced">
      <BtnLink touch href={view.href({ mode: 'add', kind: 'ingest' })}>Custom key</BtnLink>
    </Disclosure>
  </>;
  return <SettingsForm key="custom" action={SOURCES} busy={mutation.busy} cancel={view.href({ mode: 'add' })}
    label="Create key" submit={issue}>
    <input type="hidden" name="from" value={setup ? 'setup' : 'settings'} />
    <Note>Create a custom key and choose exactly what it can send.</Note>
    <SourceFields />
  </SettingsForm>;
}

export function AddSources({ setup = false }: { setup?: boolean }) {
  const view = useSettingsView('sources', setup);
  const mutation = useSettingsAction(view);
  const [issued, setIssued] = useState<Issued>();
  if (issued) return <KeyReceipt issued={issued} onDismiss={() => {
    setIssued(undefined);
    window.history.replaceState(null, '', view.href(setup ? { saved: 'Source added.' } : undefined));
  }} />;
  return <>
    <SettingsDrawer title="Add agent" focusKey={view.kind} focus={view.kind === 'ingest'}>
      <AddSourceFlow setup={setup} view={view} mutation={mutation} onIssue={setIssued} />
      <SettingsFeedback message={mutation.message} />
    </SettingsDrawer>
    {setup && <div><BtnLink href="/" touch>{mutation.message?.text === 'Source added.' ? 'Go to dashboard' : 'Skip for now'}</BtnLink></div>}
  </>;
}

function summary(source: SourceView) { return source.accepts?.join(', ') || 'No payloads'; }

export function SourcesSettings({ sources }: { sources: SourceView[] }) {
  const view = useSettingsView('sources');
  const mutation = useSettingsAction(view);
  const [issued, setIssued] = useState<Issued>();
  const roster = useRoster();
  const unavailable = roster.errors.some(e => e.source === 'roster');
  const health = (source: SourceView) => {
    if (!source.accepts?.includes('agents')) return ['idle', 'Push only'];
    if (unavailable) return ['unknown', 'Check unavailable'];
    if (roster.errors.some(e => e.source === source.id)) return ['error', 'Check failed'];
    if (!roster.updatedAt) return ['unknown', 'Configured'];
    return roster.agents?.some(a => a.source === source.id) ? ['done', 'Agent reported'] : ['idle', 'Awaiting agent'];
  };
  const provenance = (source: SourceView) => {
    if (!source.accepts?.includes('agents')) return 'Configured; no automatic roster check.';
    if (unavailable) return roster.updatedAt ? `Roster unavailable · last response ${relative(roster.updatedAt)}` : 'Roster unavailable.';
    return roster.updatedAt ? `Automatic roster check · ${relative(roster.updatedAt)}` : 'Waiting for the first roster check.';
  };
  const glyph = (source: SourceView) => { const [status, label] = health(source); return <StatusGlyph status={status} label={label} />; };
  return <SettingsList view={view} title="Agents" caption="Connected agents and sources" rows={sources} rowKey={s => s.id} name={s => s.name} nameAfter={1}
    columns={[
      { key: 'health', header: 'Health', render: glyph },
      { key: 'origin', header: 'Origin', wideOnly: true, render: s => <OriginTag origin={s.origin} /> },
      { key: 'summary', header: 'Summary', wideOnly: true, render: s => <CellPreview text={summary(s)} /> },
    ]}
    addLabel="agent" empty="No agents connected yet. Add one to get a setup prompt."
    locked={mutation.busy || !!issued} message={mutation.message}
    receipt={issued && <KeyReceipt issued={issued} onDismiss={() => {
      window.history.replaceState(null, '', view.href({ row: issued.id }));
      setIssued(undefined);
    }} />}
    add={<AddSourceFlow view={view} mutation={mutation} onIssue={setIssued} />}
    detail={source => {
      const editable = source.origin === 'ui';
      const read = view.href({ row: source.id });
      if (editable && view.mode === 'edit') return <SettingsForm key={source.id} action={SOURCES} busy={mutation.busy} cancel={read}
        submit={mutation.submit(() => ({ next: read, message: 'Source saved.', refresh: true }))}>
        <input type="hidden" name="action" value="update" /><input type="hidden" name="id" value={source.id} />
        <SourceFields source={source} />
      </SettingsForm>;
      if (editable && (view.mode === 'remove' || view.mode === 'rotate')) {
        const rotate = view.mode === 'rotate';
        return <SettingsConfirm key={`${source.id}:${view.mode}`} action={SOURCES} busy={mutation.busy} cancel={read}
          label={rotate ? 'Confirm rotate key' : 'Confirm remove'} prompt={rotate
            ? `Rotate the key for ${source.name}? The current key stops working immediately, and you get a new setup prompt.`
            : `Remove ${source.name}? This revokes its key. Previously recorded activity stays.`}
          submit={mutation.submit(result => {
            if (rotate) {
              if (!result.token || !result.issuedAt) throw new Error('No key was returned. Try rotating again.');
              setIssued({ id: source.id, name: source.name, token: result.token, accepts: source.accepts ?? [], issuedAt: result.issuedAt });
              return {};
            }
            return { next: view.href(), message: `Removed ${source.name}.`, refresh: true };
          })}>
          <input type="hidden" name="action" value={rotate ? 'rotate' : 'delete'} /><input type="hidden" name="id" value={source.id} />
        </SettingsConfirm>;
      }
      const facts: [string, React.ReactNode][] = [
        ['Health', glyph(source)], ['Health source', provenance(source)], ['ID', source.id], ['Origin', <OriginTag key="origin" origin={source.origin} />],
        ['Summary', summary(source)],
      ];
      if (source.team && source.team !== source.name) facts.push(['Group', source.team]);
      if (source.preset) facts.push(['Preset', source.preset]);
      if (source.callbackUrl) facts.push(['Approval callback', source.callbackUrl]);
      return <>
        <Facts items={facts} />
        {!editable && <Note>Managed by {source.origin === 'file' ? 'yaml' : 'env'}; edit there. This source is read-only.</Note>}
        <ActionRow>
          {editable && !mutation.busy && <BtnLink href={view.href({ row: source.id, mode: 'edit' })}>Edit</BtnLink>}
          {editable && !mutation.busy && <>
            <BtnLink touch href={view.href({ row: source.id, mode: 'rotate' })}>Rotate key</BtnLink>
            <BtnLink tone="crit" href={view.href({ row: source.id, mode: 'remove' })}>Remove</BtnLink>
          </>}
        </ActionRow>
        <McpSetup key={source.id} />
      </>;
    }} />;
}
