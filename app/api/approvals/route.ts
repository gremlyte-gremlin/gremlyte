import { NextResponse } from 'next/server';
import { getHub } from '@/lib/connectors/hub';
import { canDecide } from '@/lib/session';
import { withLegacyFields } from '@/lib/approvals-legacy';

export const dynamic = 'force-dynamic';

// Open approvals (pending/deciding) from every connector. Decided items live at /api/approvals/history.
export async function GET() {
  try {
    const { open, errors } = await getHub().approvals();
    if (!open.length && errors.length) return NextResponse.json({ error: 'request failed', items: [] }, { status: 503 });
    return NextResponse.json(open.map(withLegacyFields));
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed', items: [] }, { status: 503 });
  }
}

/** Deprecated wrapper over POST /api/approvals/{id}/decide: { id, decision: 'approved' | 'rejected', confirmed, revision }. */
export async function PATCH(req: Request) {
  if (!(await canDecide())) return NextResponse.json({ error: 'decisions require a dashboard session' }, { status: 403 });
  try {
    const { id, decision, confirmed, revision } = await req.json();
    if (typeof id !== 'string' || (decision !== 'approved' && decision !== 'rejected')) {
      return NextResponse.json({ error: 'id and decision ("approved"|"rejected") are required' }, { status: 400 });
    }
    const hub = getHub();
    const item = await hub.findApproval(id);
    if (!item) return NextResponse.json({ error: 'not found' }, { status: 404 });
    const r = await hub.decide(item.id, decision === 'approved' ? 'approve' : 'reject', undefined, confirmed, revision);
    return NextResponse.json(r.body, { status: r.status });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
