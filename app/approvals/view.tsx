'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ApprovalCard, type Approval } from '@/components/approval-card';
import { useReadOnly } from '@/components/access';
import { ActionLink, ActionRow, Btn, ErrorNote, Note, PageHeader } from '@/components/tui';
import { pauseApprovalsPolling, useApprovals } from '@/lib/use-approvals-count';

function decisionFailure(status: number, data: { error?: string; state?: string; delivery?: string }, action: string) {
  if (status === 401 || status === 403) return `Could not ${action}: the decision was not sent. Sign in with permission to decide.`;
  if (data.error === 'confirmation required') return `Could not ${action}: the decision was not sent. Review the warning and use Confirm.`;
  if (data.error === 'content changed') return `Could not ${action}: the request changed after you opened it, so nothing was sent. Review the current version, then decide.`;
  if (data.state === 'expired') return `Could not ${action}: the request expired, so nothing was sent.`;
  if (data.delivery === 'not-sent') return status === 503
    ? `Could not ${action}: the decision was not sent. Ask an administrator to check the source configuration before retrying.`
    : `Could not ${action}: the source could not be reached and the decision was not sent. Check the source connection and retry.`;
  if (data.state === 'failed') return 'Decision failed. Check the queue, history and source before trying again.';
  if (status === 404 || status === 409) return `Could not ${action}. Check the queue, history and source before trying again.`;
  return `Could not confirm whether the request to ${action} took effect. Check Approval History and the source before retrying.`;
}

type Receipt = { title: string; outcome: string; failed: boolean; initiator: HTMLButtonElement };

function confirmedOutcome(state: unknown) {
  if (state === 'approved') return 'Approved.';
  if (state === 'rejected') return 'Rejected.';
  if (state === 'pending') return 'Reset to pending.';
  if (state === 'expired') return 'Reset. The request has since expired.';
}

export default function ApprovalsPage() {
  return <Suspense fallback={<PageHeader title="Approvals" subtitle="Loading approvals…" />}><ApprovalQueue /></Suspense>;
}

function ApprovalQueue() {
  const requested = useSearchParams().get('request');
  const target = useRef<HTMLElement>(null);
  const readOnly = useReadOnly();
  const { items, loaded, error, refresh } = useApprovals<Approval>();
  const matched = items.some(item => item.id === requested);
  useEffect(() => {
    if (requested && matched) target.current?.focus();
  }, [requested, matched]);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const setBusyId = (id: string, on: boolean) => setBusy(prev => { const n = new Set(prev); if (on) n.add(id); else n.delete(id); return n; });
  const pending = useRef(new Set<string>());
  const [receipt, setReceipt] = useState<Receipt>();
  const receiptRegion = useRef<HTMLDivElement>(null);
  const focusedReceipt = useRef<Receipt>(null);
  useEffect(() => {
    // Don't steal focus if the operator has already moved to another control.
    if (receipt && focusedReceipt.current !== receipt && !receipt.initiator.isConnected && document.activeElement === document.body) {
      receiptRegion.current?.focus();
      focusedReceipt.current = receipt;
    }
  }, [receipt, items]);
  const [denyingId, setDenyingId] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const setReason = (id: string, reason: string) => setReasons(prev => ({ ...prev, [id]: reason }));

  // A decision with an external side effect can take up to ~200s; don't let a poll mid-flight
  // swap the card out from under the operator.
  useEffect(() => {
    pauseApprovalsPolling(busy.size > 0);
    return () => pauseApprovalsPolling(false);
  }, [busy]);

  const decide = async (id: string, decision: 'approve' | 'reject' | 'reset', initiator: HTMLButtonElement, o: { reason?: string; confirmed?: boolean } = {}) => {
    if (readOnly || pending.current.has(id)) return;
    const shown = items.find(item => item.id === id);
    const title = shown?.title || id;
    const report = (outcome: string, failed = true) => setReceipt({ title, outcome, failed, initiator });
    pending.current.add(id);
    setBusyId(id, true);
    try {
      const res = await fetch(`/api/approvals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reason: o.reason || undefined, confirmed: o.confirmed === true, revision: shown?.revision }),
      });
      const data = await res.json().catch(() => null);
      const outcome = res.ok && data?.ok === true ? confirmedOutcome(data.state) : undefined;
      report(outcome ?? decisionFailure(res.status, data ?? {}, decision), !outcome);
      if (outcome && decision === 'reject') {
        setDenyingId(current => current === id ? null : current);
        setReason(id, '');
      }
    } catch {
      report(decisionFailure(0, {}, decision));
    } finally {
      await refresh();
      pending.current.delete(id);
      setBusyId(id, false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <PageHeader
          title="Approvals"
          subtitle="Anything an agent queued for a human decision, in one place"
          right={<Link href="/approvals/history" className="text-sm text-ink-muted hover:text-ink">[ ↺ History ]</Link>}
        />
        <div ref={receiptRegion} role="status" aria-live="polite" aria-atomic="true" tabIndex={receipt ? -1 : undefined}>
          {receipt && (() => { const body = <><strong>{receipt.title}:</strong> {receipt.outcome} <ActionLink href="/approvals/history">History</ActionLink></>; return receipt.failed ? <ErrorNote>{body}</ErrorNote> : <Note>{body}</Note>; })()}
        </div>
      </div>

      {readOnly && <Note>Read-only access. Approvals cannot be changed.</Note>}
      {!loaded && !error && <Note>Loading approvals…</Note>}
      {error && <ActionRow><ErrorNote>Couldn’t load approvals.{loaded ? ' Showing the last queue.' : ''} Retrying automatically.</ErrorNote>
        <Btn touch disabled={busy.size > 0} onClick={() => void refresh()}>Retry approvals</Btn></ActionRow>}
      {loaded && !error && items.length === 0 && <p className="text-sm text-good"><span aria-hidden="true">✓ </span>All caught up — nothing waiting on you.</p>}

      {requested && !matched && loaded && !error && <div role="status">
        <Note>This request is no longer in the pending queue. It may already be resolved or expired. <ActionLink href="/approvals/history">Check Approval History</ActionLink>.</Note>
      </div>}
      <div className="flex flex-col gap-5">
        {items.map(item => (
          <section key={item.id} aria-label={item.title} ref={item.id === requested ? target : undefined}
            tabIndex={item.id === requested ? -1 : undefined}>
          {/* Keyed by content: if it changes during the confirm step, that step starts over. */}
          <ApprovalCard
            key={item.revision}
            item={item}
            readOnly={readOnly}
            busy={busy.has(item.id)}
            denyingId={denyingId}
            denyReason={reasons[item.id] ?? ''}
            onDecide={decide}
            onStartDeny={setDenyingId}
            onCancelDeny={() => { setDenyingId(null); setReason(item.id, ''); }}
            onDenyReasonChange={value => setReason(item.id, value)}
          />
          </section>
        ))}
      </div>
    </div>
  );
}
