import { NextResponse } from 'next/server';
import { getHub } from '@/lib/connectors/hub';
import type { PaperclipConnector } from '@/lib/connectors/builtin/paperclip';
import { ConnectorError } from '@/lib/connectors/types';
import { getStatusHistory, recordStatusSnapshot } from '@/lib/db';
import type { PaperclipAgent, PaperclipRoster, PaperclipTeam } from '@/lib/paperclip-roster';

export const dynamic = 'force-dynamic';

// Thin wrapper over the paperclip connector (30s cache lives in the connector). Keeps the old
// response shape: { teams: [{ id, name, href, agents|null }], error? }.
function json(payload: PaperclipRoster, status = 200) {
  return NextResponse.json(payload, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET() {
  const inst = getHub().of('paperclip')[0];
  if (!inst) return json({ teams: [] });
  try {
    const { teams: raw, expected } = await (inst.connector as PaperclipConnector).roster();
    const teams: PaperclipTeam[] = raw.map(t => ({
      id: t.id, name: t.name, href: t.href,
      agents: t.agents && t.agents.map(a => {
        // Locally observed history, not a backfill from Paperclip; legacy per-company key.
        let history: PaperclipAgent["history"] = null;
        const key = `paperclip:${t.id}:${a.id}`;
        try {
          recordStatusSnapshot(key, a.status.toUpperCase(), inst.cfg.id);
          history = { snapshots: getStatusHistory(key), receivedAt: Date.now() };
        } catch { /* SQLite history is optional */ }
        return { id: a.id, name: a.name, title: a.title, status: a.status, history, lastHeartbeatAt: a.lastHeartbeatAt };
      }),
    }));
    return json({ teams, ...(teams.length < expected ? { error: 'Could not load one or more configured Paperclip teams.' } : {}) },
      teams.length || !expected ? 200 : 502);
  } catch (e) {
    if (e instanceof ConnectorError) return json({ teams: [], error: e.message }, 503);
    console.error('[paperclip]', e);
    return json({ teams: [], error: 'Could not load one or more configured Paperclip teams.' }, 502);
  }
}
