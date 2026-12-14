import { NextResponse } from 'next/server';
import { redis } from '@/lib/redis';
import { getHub } from '@/lib/connectors/hub';
import { stateKey } from '@/lib/connectors/builtin/openclaw';
import type { OpenClawConfig } from '@/lib/connectors/config';

export const dynamic = 'force-dynamic';

// Thin wrapper over the openclaw connector; the response keeps the old AgentState[] shape.
// The STALE rule (RUNNING with no signal for > staleAfterMin) now lives in the hub.
export async function GET() {
  const hub = getHub();
  const inst = hub.of('openclaw')[0];
  if (!inst) return NextResponse.json([]);
  const cfg = inst.cfg as OpenClawConfig;
  const { agents } = await hub.roster({ record: true, kind: 'openclaw' }); // each poll doubles as a history sample
  const states = cfg.agents.flatMap(def => {
    const a = agents.find(x => x.id === `${cfg.id}:${def.key}`);
    if (!a) return [];
    return [{
      key: def.key, name: def.name, emoji: def.emoji, role: def.role, accent: def.accent,
      status: (a.rawStatus ?? 'UNKNOWN').toUpperCase(), task: a.task, lastActive: a.lastSignal,
    }];
  });
  return NextResponse.json(states);
}

// How status is written (plugin / redis-agent.sh / ingest clients).
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }); }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'invalid body' }, { status: 400 });
  const { key, status, task } = body;
  const known = getHub().of('openclaw').some(i => (i.cfg as OpenClawConfig).agents.some(a => a.key === key));
  if (typeof key !== 'string' || !known) return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
  if (status !== undefined && !(typeof status === 'string' && /^[A-Za-z][A-Za-z_ -]{0,39}$/.test(status))) {
    return NextResponse.json({ error: 'invalid status' }, { status: 400 });
  }
  if (task !== undefined && !(typeof task === 'string' && task.length <= 1000)) {
    return NextResponse.json({ error: 'invalid task' }, { status: 400 });
  }

  const update: Record<string, string> = {
    status: status || 'idle',
    updated_at: new Date().toISOString(),
  };
  if (task !== undefined) update.task = task;

  await redis.hset(stateKey(key), update);
  return NextResponse.json({ ok: true });
}
