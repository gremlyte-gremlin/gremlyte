import { NextResponse } from 'next/server';
import { getHub } from '@/lib/connectors/hub';
import { withLegacyFields } from '@/lib/approvals-legacy';

export const dynamic = 'force-dynamic';

// Everything /api/approvals leaves out because it is already decided. A separate endpoint so a
// slow history fetch never competes with the 10s poll of the live queue.
export async function GET() {
  try {
    const { done } = await getHub().approvals();
    return NextResponse.json(done.map(withLegacyFields));
  } catch (e) {
    console.error('[api]', e); return NextResponse.json([], { status: 503 });
  }
}
