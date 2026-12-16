'use client';

import { useRef, useState, type ReactNode } from 'react';
import { ActionRow, Btn, InlineConfirm, Panel, Spinner, tuiInput } from '@/components/tui';
import { relative } from '@/lib/time';
import { safeHref } from '@/lib/connectors/merge';
import type { ApprovalItem } from '@/lib/connectors/types';

export type Approval = ApprovalItem;

// Hermes sends fb/ig; any other source names its platform itself.
const PLATFORM_ALIASES = new Map([['fb', 'facebook'], ['ig', 'instagram']]);
const platformName = (p: unknown) => {
  const name = typeof p === 'string' ? p.trim().toLowerCase().slice(0, 30) : '';
  return PLATFORM_ALIASES.get(name) ?? (name || 'social');
};

function title(item: Approval): string {
  const mid = item.kind === 'social_post' ? platformName(item.fields?.platform) : (item.level || 'info');
  return [item.source, mid, relative(item.ts)].filter(Boolean).join(' · ');
}

function Outcome({ item }: { item: Approval }) {
  const s = item.state;
  if (s === 'pending') return null;
  if (s === 'deciding') return <div className="text-warn"><span aria-hidden="true">◐ </span>Waiting for the source to confirm. Check its status before retrying.</div>;
  if (s === 'expired') return <div className="text-warn"><span aria-hidden="true">! </span>Expired {relative(item.expiresAt)}. Nobody decided.</div>;
  return <div className={s === 'approved' ? 'text-good' : 'text-crit'}><span aria-hidden="true">{s === 'approved' ? '✓' : '✕'} </span>{s === 'approved' ? 'Approved' : s === 'failed' ? 'Failed' : 'Rejected'}</div>;
}

function Body({ item }: { item: Approval }) {
  const f = item.fields ?? {};
  const img = item.media?.[0];
  const link = typeof f.source_url === 'string' ? safeHref(f.source_url) : undefined;
  const social = item.kind === 'social_post';
  // Everything except the keys the social layout already shows.
  const rest = Object.entries(f).filter(([k]) => !(social && ['platform', 'topic', 'source_url'].includes(k)));
  return (
    <>
      <div className="flex gap-4">
        {img && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={img.url} alt={img.alt || 'Attachment'} className="size-32 shrink-0 border border-border object-cover" />
        )}
        <div className="min-w-0 flex-1">
          {social && typeof f.topic === 'string' && <p className="text-sm text-ink-muted"><span className="text-accent">{platformName(f.platform)}</span> · {f.topic}</p>}
          {social && item.title && item.title !== item.body && item.title !== f.topic && <p className="break-words text-sm font-bold">{item.title}</p>}
          <p className="whitespace-pre-wrap break-words text-sm">{social ? item.body : item.title}</p>
          {!social && item.body && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-muted">{item.body}</p>}
        </div>
      </div>
      {rest.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-ink-muted">
          {rest.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="break-all text-ink">{String(v)}</dd></div>)}
        </dl>
      )}
      {link && <a href={link} target="_blank" rel="noopener noreferrer" className="block break-all text-xs text-accent-text hover:underline">↗ {link}</a>}
      {item.result && item.state !== 'pending' && (
        <p className={`break-all text-xs ${item.state === 'failed' ? 'text-crit' : 'text-ink-faint'}`}>{item.result}</p>
      )}
    </>
  );
}

function Frame({ item, children }: { item: Approval; children: ReactNode }) {
  return (
    <Panel title={title(item)}>
      <div className="flex flex-col gap-3 font-mono">
        <Body item={item} />
        {children}
      </div>
    </Panel>
  );
}

/** Read-only rendering for history: no handlers, no buttons. */
export function ApprovalView({ item }: { item: Approval }) {
  return <Frame item={item}><Outcome item={item} /></Frame>;
}

export function ApprovalCard({
  item, busy, readOnly, denyingId, denyReason, onDecide, onStartDeny, onCancelDeny, onDenyReasonChange,
}: {
  item: Approval;
  busy: boolean;
  readOnly?: boolean;
  denyingId: string | null;
  denyReason: string;
  /** `confirmed` is true only after the inline confirm step below. */
  onDecide: (id: string, decision: 'approve' | 'reject' | 'reset', initiator: HTMLButtonElement, o?: { reason?: string; confirmed?: boolean }) => void;
  onStartDeny: (id: string) => void;
  onCancelDeny: () => void;
  onDenyReasonChange: (value: string) => void;
}) {
  const risky = item.sideEffect !== 'none';
  // An approval with an external side effect needs a second explicit click.
  const [confirming, setConfirming] = useState<'approve' | 'reset'>();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = () => {
    setConfirming(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const can = (d: 'approve' | 'reject') => item.decisions.includes(d);

  let actions: ReactNode;
  if (item.state === 'deciding' && !busy && !item.resettable) {
    actions = <Outcome item={item} />; // may still be in flight: no reset yet
  } else if (item.state === 'deciding' && !busy) {
    // Nobody in this session is waiting on it: the source never confirmed. Reset needs a second click.
    actions = confirming === 'reset'
      ? <InlineConfirm label="Confirm reset" prompt="The source may have already acted. Reset only after checking the source; retrying could repeat the action."
          cancel={cancel} onConfirm={e => { setConfirming(undefined); onDecide(item.id, 'reset', e.currentTarget, { confirmed: true }); }} />
      : <ActionRow>
          <span className="text-ink"><span aria-hidden="true" className="text-warn">◐ </span>Stuck deciding{item.claimedAt ? ` since ${relative(item.claimedAt)}` : ''}. Check the source, then reset to retry.</span>
          <Btn ref={trigger} touch onClick={() => setConfirming('reset')}>Reset</Btn>
        </ActionRow>;
  } else if (item.state !== 'pending') {
    actions = <Outcome item={item} />;
  } else if (denyingId === item.id) {
    actions = (
      <div className="flex flex-wrap items-center gap-2">
        <input
          autoFocus
          aria-label="Reject reason"
          value={denyReason}
          onChange={e => onDenyReasonChange(e.target.value)}
          placeholder="Reason (optional)"
          className={`${tuiInput} min-w-48 flex-1`}
          disabled={busy}
          onKeyDown={e => { if (e.key === 'Escape' && !busy) onCancelDeny(); }}
        />
        <Btn tone="crit" disabled={busy} onClick={e => onDecide(item.id, 'reject', e.currentTarget, { reason: denyReason })}>
          {busy ? <Spinner label="Rejecting" /> : <span aria-hidden="true">✕ </span>}Confirm reject
        </Btn>
        <Btn disabled={busy} onClick={onCancelDeny} touch>Cancel</Btn>
      </div>
    );
  } else if (confirming === 'approve') {
    actions = <InlineConfirm label="Confirm approval" tone="good" busy={busy}
      prompt={item.confirmText || 'This approval takes an action outside Gremlyte.'} cancel={cancel}
      onConfirm={e => { setConfirming(undefined); onDecide(item.id, 'approve', e.currentTarget, { confirmed: true }); }} />;
  } else {
    actions = (
      <div className="flex flex-wrap items-center gap-2">
        {can('approve') && (
          <Btn ref={trigger} tone="good" disabled={busy} onClick={e => (risky ? setConfirming('approve') : onDecide(item.id, 'approve', e.currentTarget, { confirmed: true }))}>
            {busy ? <Spinner label="Working" /> : <span aria-hidden="true">✓ </span>}{busy ? 'Working…' : risky ? 'Approve…' : 'Approve'}
          </Btn>
        )}
        {can('reject') && (
          <Btn tone="crit" disabled={busy} onClick={e => (risky ? onStartDeny(item.id) : onDecide(item.id, 'reject', e.currentTarget))}><span aria-hidden="true">✕ </span>Reject</Btn>
        )}
      </div>
    );
  }

  return (
    <Frame item={item}>
      {item.state === 'pending' && item.expiresAt && <p className="text-xs text-ink-muted">Expires {relative(item.expiresAt)}</p>}
      <fieldset disabled={readOnly} className="min-w-0">{actions}</fieldset>
      {busy && <p role="status" className="text-xs text-ink-muted">Waiting for the request to finish. Check the source before retrying if no outcome appears.</p>}
    </Frame>
  );
}
