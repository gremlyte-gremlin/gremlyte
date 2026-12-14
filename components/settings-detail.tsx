'use client';

import { useEffect, useRef, useState, type ReactNode, type SubmitEventHandler } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ActionLink, ActionRow, Btn, BtnLink, DataTable, ErrorNote, FormStack, InlineConfirm, isTypingTarget, Note, Panel, Stack, useListNav, type Column } from '@/components/tui';
import { settingsHref, type SettingsTab, type SettingsView } from '@/lib/settings-view';

type Message = { text: string; error?: boolean };
type Result = { id?: string; token?: string; count?: number; unit?: string; error?: string };

function actionFailure(tab: SettingsTab, mode: string, action?: FormDataEntryValue) {
  const name = tab === 'infra' ? 'service' : tab === 'users' ? 'user' : 'source';
  if (action === 'test') return 'Couldn’t test this source. Check its address and credentials, then try again.';
  const operation = mode === 'rotate' ? 'rotate the token' : mode === 'password' ? 'reset the password'
    : mode === 'disable' || mode === 'enable' ? 'change account access'
      : mode === 'remove' ? `remove this ${name}` : mode === 'add' ? `add the ${name}` : `save this ${name}`;
  return `Couldn’t confirm the request to ${operation}. Check Settings before retrying, or ask an administrator to verify access and configuration.`;
}

export function useSettingsView(tab: SettingsTab, setup = false) {
  const params = useSearchParams();
  const row = params.get('row') ?? '';
  const mode = params.get('mode') ?? '';
  const kind = params.get('kind') ?? '';
  const error = params.get('error');
  const saved = params.get('saved');
  const fallback: Message | undefined = error ? {
    text: /^(request failed|could not save|forbidden)/i.test(error) ? actionFailure(tab, mode) : error,
    error: true,
  }
    : saved ? { text: saved }
    : params.has('sourceSaved') ? { text: 'Sources updated.' }
    : params.has('infraSaved') ? { text: 'Infra services updated.' } : undefined;
  const href = (view?: SettingsView) => settingsHref(tab, view, setup);
  return { tab, row, mode, kind, href, fallback };
}

type View = ReturnType<typeof useSettingsView>;
type Outcome = { message?: string; next?: string; refresh?: boolean };

export function useSettingsAction(view: View) {
  const router = useRouter();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ key: string; message: Message }>();
  const key = view.href(view);
  const submit = (onSuccess: (result: Result, fields: Record<string, FormDataEntryValue>) => Outcome,
    { method = 'POST', fields: extra, onError }: { method?: 'POST' | 'DELETE'; fields?: Record<string, boolean>; onError?: () => void } = {}): SubmitEventHandler<HTMLFormElement> => async e => {
    e.preventDefault();
    if (pending.current) return;
    const form = e.currentTarget;
    const fields = Object.fromEntries(new FormData(form, (e.nativeEvent as SubmitEvent).submitter));
    const location = window.location.href;
    pending.current = true;
    setBusy(true);
    setNotice(undefined);
    let failure = actionFailure(view.tab, view.mode, fields.action);
    try {
      // A hidden input named "action" masks the form.action DOM property.
      const response = await fetch(form.getAttribute('action')!, {
        method, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: method === 'DELETE' ? undefined : JSON.stringify({ ...fields, ...extra }),
      });
      const data: Result = response.status === 204 ? {} : await response.json().catch(() => null) ?? (response.ok ? null : {});
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) failure = 'This change was not saved. Sign in as an administrator and try again.';
        else if (response.status === 429) failure = 'This change was not saved. Wait a moment and try again.';
        else if (response.status === 404) failure = 'This item no longer exists. Close its details and refresh the list.';
        else if ((response.status === 400 || response.status === 409) && data.error && !/^request failed/i.test(data.error)) {
          failure = `${data.error} Review the form or close this action.`;
        }
        throw new Error();
      }
      if (response.status !== 204 && !data) throw new Error();
      if (location !== window.location.href) return;
      const { message, next, refresh } = onSuccess(data, fields);
      if (message) setNotice({ key: next ?? key, message: { text: message } });
      if (next) router.replace(next, { scroll: false });
      if (refresh) router.refresh();
    } catch {
      if (location === window.location.href) {
        onError?.();
        setNotice({ key, message: { text: failure, error: true } });
      }
    } finally {
      setBusy(false);
      pending.current = false;
    }
  };
  return { busy, submit, message: notice?.key === key ? notice.message : view.fallback };
}

export function SettingsFeedback({ message }: { message?: Message }) {
  return message && <div role="status">{message.error ? <ErrorNote>{message.text}</ErrorNote> : <Note>{message.text}</Note>}</div>;
}

export function SettingsList<T>({ view, title, caption, rows, rowKey, name, nameHeader = 'Name', columns, nameAfter = 0,
  addLabel, add, detail, message, empty, intro, locked = false, receipt }: {
  view: View; title: string; caption: string; rows: T[]; rowKey: (row: T) => string; name: (row: T) => string;
  nameHeader?: string; nameAfter?: number; columns: Column<T>[]; addLabel: string; add: ReactNode; detail: (row: T) => ReactNode;
  message?: Message; empty: string; intro?: string; locked?: boolean; receipt?: ReactNode;
}) {
  const router = useRouter();
  const current = rows.findIndex(item => rowKey(item) === view.row);
  const adding = view.mode === 'add';
  const open = adding || current >= 0 || !!receipt;
  const rowHref = (row: T) => view.href({ row: rowKey(row) });
  const origin = useRef<string>(null);
  const select = (i: number) => {
    const href = rowHref(rows[i]);
    origin.current = href;
    router.push(href, { scroll: false });
  };
  const { index, setIndex } = useListNav(open || locked ? 0 : rows.length, select);
  const closeHref = view.href();
  const addHref = view.href({ mode: 'add' });
  const openerHref = adding ? addHref : view.href({ row: view.row });
  const list = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returned = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (open) {
      origin.current ??= openerHref;
      returned.current = null;
    } else if (!locked && origin.current) {
      const links = list.current?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [];
      const trigger = Array.from(links).find(link => link.getAttribute('href') === origin.current);
      origin.current = null;
      returned.current = trigger ?? null;
      (trigger ?? heading.current)?.focus();
    } else if (returned.current && !returned.current.isConnected) {
      // A refresh from a successful deletion can arrive after the drawer closes.
      if (document.activeElement === document.body) heading.current?.focus();
      returned.current = null;
    }
  }, [open, locked, openerHref, rows]);

  useEffect(() => {
    if (!open || locked || receipt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      router.push(closeHref, { scroll: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, locked, receipt, router, closeHref]);
  const tableColumns = [...columns];
  tableColumns.splice(nameAfter, 0, { key: 'name', header: nameHeader, wrap: true,
    render: item => locked ? name(item) : <ActionLink href={rowHref(item)} scroll={false}
      onNavigate={() => { origin.current = rowHref(item); }}>{name(item)}</ActionLink> });
  return <Stack>
    <div ref={list}>
      <Panel title={title} headingRef={heading} rightAction right={locked ? <Btn disabled touch>+ add {addLabel}</Btn> : <BtnLink href={addHref} tone="accent" onNavigate={() => { origin.current = addHref; }}>+ add {addLabel}</BtnLink>}>
        <Stack>
          {intro && <Note>{intro}</Note>}
          {rows.length ? <DataTable caption={caption} rows={rows} rowKey={rowKey} columns={tableColumns} subtleSelection
            selected={adding ? undefined : current >= 0 ? current : index}
            onSelect={locked ? undefined : i => { setIndex(i); select(i); }} /> : <Note>{empty}</Note>}
        </Stack>
      </Panel>
    </div>
    {receipt ?? (open && <SettingsDrawer title={adding ? `Add ${addLabel}` : name(rows[current])}
      close={locked ? undefined : closeHref} focusKey={view.href(view)} focus={view.mode !== 'remove' && view.mode !== 'rotate' && view.mode !== 'disable'}>
      {adding ? add : detail(rows[current])}
      <SettingsFeedback message={message} />
    </SettingsDrawer>)}
    {!open && message && <SettingsDrawer title="Result" close={view.fallback ? closeHref : undefined} focus={false}>
      <SettingsFeedback message={message} />
    </SettingsDrawer>}
  </Stack>;
}

export function SettingsDrawer({ title, close, focusKey, focus = true, receipt = false, children }: {
  title: string; close?: string; focusKey?: string; focus?: boolean; receipt?: boolean; children: ReactNode;
}) {
  const start = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) start.current?.focus();
  }, [focusKey, focus]);
  return <Panel title={title} right={close && <BtnLink href={close}>Close</BtnLink>} className={receipt ? 'border-crit' : undefined}>
    <div ref={start} tabIndex={-1} aria-label={title}><Stack>{children}</Stack></div>
  </Panel>;
}

export function SettingsForm({ action, submit, busy, cancel, label = 'Save', children }: {
  action: string; submit: SubmitEventHandler<HTMLFormElement>; busy: boolean; cancel?: string; label?: string; children: ReactNode;
}) {
  return <FormStack action={action} onSubmit={submit}>
    {children}
    <ActionRow>
      <Btn type="submit" tone="accent" disabled={busy}>{busy ? 'Saving…' : label}</Btn>
      {cancel && !busy && <BtnLink href={cancel} touch>Cancel</BtnLink>}
    </ActionRow>
  </FormStack>;
}

export function SettingsConfirm({ action, submit, busy, cancel, label, children, prompt }: {
  action: string; submit: SubmitEventHandler<HTMLFormElement>; busy: boolean; cancel: string; label: string;
  children?: ReactNode; prompt: string;
}) {
  return <FormStack action={action} onSubmit={submit}>
    <InlineConfirm prompt={prompt} label={label} busy={busy} cancel={cancel}>{children}</InlineConfirm>
  </FormStack>;
}

export function useSettingsTabKeys(tabs: readonly SettingsTab[], tab: SettingsTab) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target) || !['[', ']'].includes(e.key)) return;
      e.preventDefault();
      router.push(settingsHref(tabs[(tabs.indexOf(tab) + (e.key === '[' ? -1 : 1) + tabs.length) % tabs.length]), { scroll: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router, tabs, tab]);
}
