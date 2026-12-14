'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActionRow, Btn, BtnLink, CellPreview, Choice, Disclosure, Facts, Field, FormStack, Note, OptionPicker, OriginTag, SelectField, Stack, StatusGlyph, TeamColorField, TextField } from '@/components/tui';
import { SettingsConfirm, SettingsDrawer, SettingsFeedback, SettingsForm, SettingsList, useSettingsAction, useSettingsView } from '@/components/settings-detail';
import type { SourceView } from '@/lib/managed-config';
import { PRESETS, SOURCE_LABELS, type SourceKind } from '@/lib/source-options';
import { useRoster } from '@/lib/use-roster';
import { relative } from '@/lib/time';

const SOURCES = '/api/admin/sources';
const PAYLOADS = ['agents', 'activity', 'approvals', 'limits'] as const;
const KINDS = [
  { kind: 'ingest', description: 'Receive updates pushed by agents and hooks.' },
  { kind: 'openclaw', description: 'Load agents from an OpenClaw gateway.' },
  { kind: 'paperclip', description: 'Load agents from Paperclip companies.' },
  { kind: 'redis-alerts', description: 'Read approvals from a Redis list.' },
] as const;
type Issued = { id: string; token: string; preset?: string; accepts: readonly string[] };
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
    ['Claude Code', `claude mcp add --transport http gremlyte ${url} --header "Authorization: Bearer $GREMLYTE_TOKEN"`, 3],
    ['Cursor · mcp.json', JSON.stringify({ mcpServers: { gremlyte: { url, headers: { Authorization: header } } } }, null, 2), 10],
    ['Codex · config.toml', `[mcp_servers.gremlyte]\nurl = ${JSON.stringify(url)}\nbearer_token_env_var = "GREMLYTE_TOKEN"`, 4],
  ] as const;
  return <Disclosure title="Use with MCP">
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

function TokenReceipt({ issued, onDismiss }: { issued: Issued; onDismiss: () => void }) {
  const [copy, setCopy] = useState('');
  const agent = { externalId: issued.id, name: issued.preset && issued.preset !== 'Custom' ? issued.preset : issued.id, status: 'idle' };
  const kind = PAYLOADS.find(p => issued.accepts.includes(p)) ?? 'agents';
  const payload = kind === 'agents' ? agent : kind === 'activity'
    ? { agent: issued.id, action: 'status report', status: 'completed' }
    : kind === 'limits'
      ? { provider: 'demo', account: 'demo', fetchedAt: new Date().toISOString(), windows: [{ key: 'weekly', label: 'weekly', usedPct: 45 }] }
      : { externalId: 'demo-approval', title: 'Review this request' };
  const curl = (path: string, payload: object) =>
    `curl -sS -m 5 -X POST "$GREMLYTE_URL/api/ingest/${path}" -H "Authorization: Bearer $GREMLYTE_TOKEN" -H "Content-Type: application/json" -d '${JSON.stringify(payload)}'`;
  const hook = (status: string) => [{ hooks: [{ type: 'command',
    command: curl('agents', { ...agent, name: 'Claude Code', status, tag: 'CC' }) + ' >/dev/null || true',
  }] }];
  const claude = JSON.stringify({ hooks: { UserPromptSubmit: hook('running'), Stop: hook('idle') } }, null, 2);
  return <SettingsDrawer title="Token receipt" receipt>
    <h2>Token created — copy it now, it won&apos;t be shown again</h2>
    <Field label="New ingest token" value={issued.token} readOnly autoComplete="off" onFocus={e => e.currentTarget.select()} />
    <ActionRow>
      <Btn tone="accent" onClick={async () => {
        try { await navigator.clipboard.writeText(issued.token); setCopy('Token copied.'); }
        catch { setCopy('Could not copy. Select the token and copy it manually.'); }
      }}>Copy token</Btn>
      {copy && <SettingsFeedback message={{ text: copy }} />}
    </ActionRow>
    <McpSetup token={issued.token} />
    <Note>Set GREMLYTE_URL to your dashboard URL and GREMLYTE_TOKEN to the token above before running the example.</Note>
    <TextField label={`Send a sample ${kind} payload with curl`} value={curl(kind, payload)} readOnly rows={3}
      onFocus={e => e.currentTarget.select()} />
    {issued.preset === 'Claude Code' && issued.accepts.includes('agents') && <TextField label="Claude Code settings.json hooks" value={claude} readOnly rows={8}
      onFocus={e => e.currentTarget.select()} />}
    <Btn onClick={onDismiss}>I saved it</Btn>
  </SettingsDrawer>;
}

function SecretField({ label, name, stored, required }: { label: string; name: string; stored?: boolean; required?: boolean }) {
  return <Field label={stored ? `${label} •••• — replace (optional)` : label} name={name} type="password"
    autoComplete="new-password" required={required && !stored} maxLength={4096} />;
}

function SourceFields({ source, kind }: { source?: SourceView; kind: SourceKind }) {
  return <>
    <input type="hidden" name="kind" value={kind} />
    <Field label="Source name" name="name" required maxLength={64} defaultValue={source?.name} />
    {kind === 'ingest' && <>
      <SelectField label="Preset" name="preset" defaultValue={source?.preset ?? 'Custom'}
        options={PRESETS.map(p => ({ value: p, label: p }))} />
      <Field label="Team (optional)" name="team" maxLength={64} defaultValue={source?.team} />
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
    </>}
    {(kind === 'openclaw' || kind === 'paperclip') && <>
      <Field label="Base URL" name="baseUrl" type="url" required maxLength={2048} defaultValue={source?.baseUrl} />
      <SecretField name="token" label={kind === 'openclaw' ? 'Gateway token' : 'API key'} stored={source?.hasToken} required />
      {kind === 'openclaw'
        ? <TextField label="Agents (one key=name per line)" name="agents" rows={4} maxLength={4096} required
          defaultValue={source?.agents?.map(a => `${a.key}=${a.name}`).join('\n')} />
        : <TextField label="Company UUIDs (comma- or line-separated)" name="companies" rows={4} maxLength={4096} required
          defaultValue={source?.companies?.join('\n')} />}
    </>}
    {kind === 'redis-alerts' && <Field label="Redis list key" name="redisKey" required maxLength={128} defaultValue={source?.redisKey} />}
  </>;
}

function AddSourceFlow({ setup, view, mutation, onIssue }: { setup?: boolean; view: View; mutation: Mutation; onIssue: (issued: Issued) => void }) {
  const kind = KINDS.find(k => k.kind === view.kind);
  if (!kind) return <OptionPicker label="Source type" options={KINDS.map(k => ({ label: SOURCE_LABELS[k.kind], description: k.description, href: view.href({ mode: 'add', kind: k.kind }) }))} />;
  return <SettingsForm key={kind.kind} action={SOURCES} busy={mutation.busy} cancel={view.href({ mode: 'add' })}
    label={kind.kind === 'ingest' ? 'Add source and generate token' : 'Add source'}
    submit={mutation.submit((result, fields) => {
      if (kind.kind === 'ingest') {
        if (!result.id || !result.token) throw new Error('No token was returned. Rotate the token from Settings.');
        onIssue({ id: result.id, token: result.token, preset: String(fields.preset ?? ''), accepts: PAYLOADS.filter(p => p in fields) });
        return { refresh: true };
      }
      return { next: view.href(setup ? { saved: 'Source added.' } : { row: result.id }), message: 'Source added.', refresh: true };
    })}>
    <input type="hidden" name="from" value={setup ? 'setup' : 'settings'} />
    <Note>{SOURCE_LABELS[kind.kind]}: {kind.description}</Note>
    <SourceFields kind={kind.kind} />
  </SettingsForm>;
}

export function AddSources({ setup = false }: { setup?: boolean }) {
  const view = useSettingsView('sources', setup);
  const mutation = useSettingsAction(view);
  const [issued, setIssued] = useState<Issued>();
  if (issued) return <TokenReceipt issued={issued} onDismiss={() => {
    setIssued(undefined);
    window.history.replaceState(null, '', view.href(setup ? { saved: 'Source added.' } : undefined));
  }} />;
  return <>
    <SettingsDrawer title="Add source" focusKey={view.kind} focus={!!view.kind}>
      <AddSourceFlow setup={setup} view={view} mutation={mutation} onIssue={setIssued} />
      <SettingsFeedback message={mutation.message} />
    </SettingsDrawer>
    {setup && <div><BtnLink href="/" touch>{mutation.message?.text === 'Source added.' ? 'Go to dashboard' : 'Skip for now'}</BtnLink></div>}
  </>;
}

function sourceKind(source: SourceView) { return KINDS.find(k => k.kind === source.kind)?.kind; }
function sourceLabel(source: SourceView) {
  const kind = sourceKind(source);
  return kind ? SOURCE_LABELS[kind] : source.kind;
}
function summary(source: SourceView) {
  if (source.kind === 'ingest') return source.accepts?.join(', ') || 'No payloads';
  if (source.kind === 'openclaw') return `${source.agentCount} agent${source.agentCount === 1 ? '' : 's'}`;
  if (source.kind === 'paperclip') return `${source.companyCount} ${source.companyCount === 1 ? 'company' : 'companies'}`;
  return 'Approvals';
}

const TEST_TTL = 60_000;
type SourceTest = { id: string; at: number; result: string };

export function SourcesSettings({ sources }: { sources: SourceView[] }) {
  const view = useSettingsView('sources');
  const mutation = useSettingsAction(view);
  const [issued, setIssued] = useState<Issued>();
  const [test, setTest] = useState<SourceTest>();
  useEffect(() => {
    if (!test) return;
    const expire = setTimeout(() => setTest(undefined), Math.max(0, test.at + TEST_TTL - Date.now()));
    return () => clearTimeout(expire);
  }, [test]);
  const roster = useRoster();
  const unavailable = roster.errors.some(e => e.source === 'roster');
  const health = (source: SourceView) => {
    if (source.kind === 'redis-alerts') return ['unknown', 'Configured'];
    if (source.kind === 'ingest' && !source.accepts?.includes('agents')) return ['idle', 'Push only'];
    if (unavailable) return ['unknown', 'Check unavailable'];
    if (roster.errors.some(e => e.source === source.id)) return ['error', 'Check failed'];
    if (!roster.updatedAt) return ['unknown', 'Configured'];
    if (source.kind === 'ingest') return roster.agents?.some(a => a.source === source.id) ? ['done', 'Agent reported'] : ['idle', 'Awaiting agent'];
    return ['done', 'Connected'];
  };
  const provenance = (source: SourceView) => {
    if (source.kind === 'redis-alerts' || (source.kind === 'ingest' && !source.accepts?.includes('agents'))) return 'Configured; no automatic roster check.';
    if (unavailable) return roster.updatedAt ? `Roster unavailable · last response ${relative(roster.updatedAt)}` : 'Roster unavailable.';
    return roster.updatedAt ? `Automatic roster check · ${relative(roster.updatedAt)}` : 'Waiting for the first roster check.';
  };
  const glyph = (source: SourceView) => { const [status, label] = health(source); return <StatusGlyph status={status} label={label} />; };
  return <SettingsList view={view} title="Sources" caption="Agent sources" rows={sources} rowKey={s => s.id} name={s => s.name} nameAfter={1}
    columns={[
      { key: 'health', header: 'Health', render: glyph },
      { key: 'type', header: 'Type', wideOnly: true, render: sourceLabel },
      { key: 'origin', header: 'Origin', wideOnly: true, render: s => <OriginTag origin={s.origin} /> },
      { key: 'summary', header: 'Summary', wideOnly: true, render: s => <CellPreview text={summary(s)} /> },
    ]}
    addLabel="source" empty="No sources connected yet. Add a source to start receiving agent updates."
    locked={mutation.busy || !!issued} message={mutation.message}
    receipt={issued && <TokenReceipt issued={issued} onDismiss={() => {
      window.history.replaceState(null, '', view.href({ row: issued.id }));
      setIssued(undefined);
    }} />}
    add={<AddSourceFlow view={view} mutation={mutation} onIssue={setIssued} />}
    detail={source => {
      const kind = sourceKind(source);
      const editable = source.origin === 'ui' && !!kind;
      const read = view.href({ row: source.id });
      const forgetTest = () => setTest(prior => prior?.id === source.id ? undefined : prior);
      const tested = test?.id === source.id ? test : undefined;
      if (editable && view.mode === 'edit') return <SettingsForm key={source.id} action={SOURCES} busy={mutation.busy} cancel={read}
        submit={mutation.submit(() => { forgetTest(); return { next: read, message: 'Source saved.', refresh: true }; })}>
        <input type="hidden" name="action" value="update" /><input type="hidden" name="id" value={source.id} />
        <SourceFields kind={kind} source={source} />
      </SettingsForm>;
      if (editable && (view.mode === 'remove' || (view.mode === 'rotate' && kind === 'ingest'))) {
        const rotate = view.mode === 'rotate';
        return <SettingsConfirm key={`${source.id}:${view.mode}`} action={SOURCES} busy={mutation.busy} cancel={read}
          label={rotate ? 'Confirm rotate token' : 'Confirm remove'} prompt={rotate
            ? `Rotate the token for ${source.name}? The current token stops working immediately.`
            : `Remove ${source.name}? ${source.kind === 'ingest' ? 'This revokes its token. ' : ''}Previously recorded activity stays.`}
          submit={mutation.submit(result => {
            if (rotate) {
              if (!result.token) throw new Error('No token was returned. Try rotating again.');
              setIssued({ id: source.id, token: result.token, preset: source.preset, accepts: source.accepts ?? [] });
              return {};
            }
            forgetTest();
            return { next: view.href(), message: `Removed ${source.name}.`, refresh: true };
          })}>
          <input type="hidden" name="action" value={rotate ? 'rotate' : 'delete'} /><input type="hidden" name="id" value={source.id} />
        </SettingsConfirm>;
      }
      const facts: [string, React.ReactNode][] = [
        ['Health', glyph(source)], ['Health source', provenance(source)], ['ID', source.id], ['Type', sourceLabel(source)], ['Origin', <OriginTag key="origin" origin={source.origin} />],
        ['Summary', summary(source)],
      ];
      if (tested) {
        const at = new Date(tested.at).toISOString();
        facts.push(['Manual test', <span key="test">{tested.result} · <time dateTime={at} title={at}>tested {relative(at)}</time></span>]);
      }
      if (source.team) facts.push(['Team', source.team]);
      if (source.preset) facts.push(['Preset', source.preset]);
      if (source.baseUrl) facts.push(['Base URL', source.baseUrl]);
      if (source.redisKey) facts.push(['Redis list key', source.redisKey]);
      if (source.callbackUrl) facts.push(['Approval callback', source.callbackUrl]);
      return <>
        <Facts items={facts} />
        {!editable && <Note>Managed by {source.origin === 'file' ? 'yaml' : 'env'}; edit there. This source is read-only.</Note>}
        <ActionRow>
          {editable && !mutation.busy && <BtnLink href={view.href({ row: source.id, mode: 'edit' })}>Edit</BtnLink>}
          {source.kind !== 'ingest' && <FormStack action={SOURCES} onSubmit={mutation.submit(result => {
            const found = result.count !== undefined && result.unit ? ` (found ${result.count} ${result.unit})` : '';
            setTest({ id: source.id, result: `Passed${found}`, at: Date.now() });
            return {};
          }, { onError: () => setTest({ id: source.id, result: 'Did not pass', at: Date.now() }) })}>
            <input type="hidden" name="action" value="test" /><input type="hidden" name="id" value={source.id} />
            <Btn type="submit" disabled={mutation.busy}>{mutation.busy ? 'Testing…' : 'Test'}</Btn>
          </FormStack>}
          {editable && !mutation.busy && <>
            {kind === 'ingest' && <BtnLink touch href={view.href({ row: source.id, mode: 'rotate' })}>Rotate token</BtnLink>}
            <BtnLink tone="crit" href={view.href({ row: source.id, mode: 'remove' })}>Remove</BtnLink>
          </>}
        </ActionRow>
        {kind === 'ingest' && <McpSetup key={source.id} />}
      </>;
    }} />;
}
