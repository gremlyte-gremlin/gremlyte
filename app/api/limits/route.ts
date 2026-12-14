import { NextResponse } from 'next/server';
import { getConfig } from '@/lib/connectors/config';
import { getDb } from '@/lib/db';
import { LIMITS_STALE_AFTER_MIN, listLimits } from '@/lib/ingest-store';

export const dynamic = 'force-dynamic';

export function GET() {
  try {
    const accounts = listLimits(getDb(), getConfig().tenant);
    return NextResponse.json({ accounts, staleAfterMin: LIMITS_STALE_AFTER_MIN }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[limits]', e);
    return NextResponse.json({ error: 'could not load plan limits' }, { status: 503 });
  }
}
