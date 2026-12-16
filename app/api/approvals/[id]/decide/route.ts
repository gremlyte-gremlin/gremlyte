import { NextResponse } from 'next/server';
import { getHub } from '@/lib/connectors/hub';
import { canDecide } from '@/lib/session';

export const dynamic = 'force-dynamic';

// POST /api/approvals/{id}/decide  { decision: 'approve'|'reject'|'reset', reason?, confirmed, revision }
// Approving needs the `revision` from GET /api/approvals: it proves the content is still what was shown.
// Session-only: ingest tokens can never decide. The gate and the atomic claim live in Hub.decide.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await canDecide())) return NextResponse.json({ error: 'decisions require a dashboard session' }, { status: 403 });
  const { id } = await params;
  let body: { decision?: unknown; reason?: unknown; confirmed?: unknown; revision?: unknown } = {};
  try { body = await req.json(); } catch { /* validated below */ }
  const decision = body.decision === 'approved' ? 'approve' : body.decision === 'rejected' ? 'reject' : body.decision;
  if (decision !== 'approve' && decision !== 'reject' && decision !== 'reset') return NextResponse.json({ error: "decision must be 'approve', 'reject' or 'reset'" }, { status: 400 });
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) || undefined : undefined;
  try {
    const hub = getHub();
    const r = decision === 'reset' ? await hub.reset(id, body.confirmed) : await hub.decide(id, decision, reason, body.confirmed, body.revision);
    return NextResponse.json(r.body, { status: r.status });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
