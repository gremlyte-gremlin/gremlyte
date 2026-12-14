import { NextResponse } from 'next/server';
import { getStatusHistory } from '@/lib/db';
import { getHub } from '@/lib/connectors/hub';
import type { OpenClawConfig } from '@/lib/connectors/config';

export const dynamic = 'force-dynamic';

// History only exists from whenever this dashboard instance started polling; a fresh deploy
// shows a mostly-empty strip until it has been running a while. That is accurate, not a bug.
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!getHub().of('openclaw').some(i => (i.cfg as OpenClawConfig).agents.some(a => a.key === key))) {
    return NextResponse.json({ error: 'unknown agent' }, { status: 404 });
  }
  try {
    const snapshots = getStatusHistory(key, 24);
    return NextResponse.json({ agent: key, snapshots });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed', snapshots: [] }, { status: 503 });
  }
}
