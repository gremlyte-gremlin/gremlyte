'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ApprovalView, type Approval } from '@/components/approval-card';
import { ErrorNote, PageHeader, Spinner } from '@/components/tui';

export default function ApprovalHistoryPage() {
  const [items, setItems] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch('/api/approvals/history')
      .then(res => { if (!res.ok) throw new Error(String(res.status)); return res.json(); })
      .then(data => { if (!Array.isArray(data)) throw new Error('bad shape'); setItems(data); })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Approval History"
        subtitle="Everything no longer open — approved, rejected, failed, or expired"
        right={<Link href="/approvals" className="text-sm text-ink-muted hover:text-ink">[ ← Back to Approvals ]</Link>}
      />

      {loading && <Spinner label="Loading history" />}
      {!loading && failed && <ErrorNote>Could not load the approval history.</ErrorNote>}
      {!loading && !failed && items.length === 0 && <p className="text-sm text-ink-faint">Nothing resolved yet.</p>}
      <div className="flex flex-col gap-5">
        {items.map(item => <ApprovalView key={item.id} item={item} />)}
      </div>
    </div>
  );
}
