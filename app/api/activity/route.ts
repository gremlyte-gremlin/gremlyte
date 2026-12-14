import { NextResponse } from 'next/server';
import { insertLogEntry, listLogEntries } from '@/lib/db';
import { getConfig } from '@/lib/connectors/config';
import { validateActivity } from '@/lib/connectors/ingest';

export const dynamic = 'force-dynamic';

// Activity/task log lives in SQLite (lib/db.ts), not the Redis audit:log
// stream — that stream was wired up but never actually written to by any
// agent. This is the durable, queryable version: agent, action, detail,
// model used, status, a consequential flag, and (2026-09-06, ported from v1)
// resource_type/resource_id/reasoning/before_value/after_value — the fields
// every agent's AGENTS.md already instructs it to send via redis-agent.sh's
// --resource/--reasoning/--before/--after/--consequential flags.

export async function GET() {
  try {
    const entries = listLogEntries(200, getConfig().tenant);
    const items = entries.map(e => ({
      id: String(e.id),
      agent: e.agent,
      action: e.action ?? undefined,
      detail: e.detail ?? undefined,
      model: e.model ?? undefined,
      status: e.status ?? undefined,
      consequential: Boolean(e.consequential),
      timestamp: e.created_at,
      resource_type: e.resource_type ?? undefined,
      resource_id: e.resource_id ?? undefined,
      reasoning: e.reasoning ?? undefined,
      before_value: e.before_value ?? undefined,
      after_value: e.after_value ?? undefined,
    }));
    return NextResponse.json(items);
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed', items: [] }, { status: 503 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const v = validateActivity(body);
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
    const { externalId, before, after, ...e } = v.value;
    const entry = insertLogEntry({ ...e, before_value: before, after_value: after, external_id: externalId, tenant_id: getConfig().tenant });
    return NextResponse.json({
      ...entry,
      id: String(entry.id),
      consequential: Boolean(entry.consequential),
      timestamp: entry.created_at,
    });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
