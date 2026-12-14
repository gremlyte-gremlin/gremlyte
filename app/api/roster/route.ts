import { NextResponse } from 'next/server';
import { getHub } from '@/lib/connectors/hub';

export const dynamic = 'force-dynamic';

// One roster for every connector: { agents: RosterAgent[], errors: [{source, error}], history }.
// Each connector fails on its own (errors), the others still render. history = 24 hourly status
// buckets per agent id, locally observed.
export async function GET() {
  const hub = getHub();
  const { agents, errors } = await hub.roster({ record: true });
  return NextResponse.json({ agents, errors, history: hub.history(agents) }, { headers: { 'Cache-Control': 'no-store' } });
}
