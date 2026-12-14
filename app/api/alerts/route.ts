import { NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { redis } from '@/lib/redis';

export const dynamic = 'force-dynamic';

// Same list the `redis-alerts` connector reads. Set GREMLYTE_ALERTS_KEY to the Redis key your writers use.
const LIST_KEY = process.env.GREMLYTE_ALERTS_KEY?.trim() || 'alerts:default';

// Same deterministic fallback id as /api/approvals, so malformed entries are stable across polls.
function fallbackId(raw: string): string {
  return createHash('sha1').update(raw).digest('hex').slice(0, 12);
}

export async function GET() {
  try {
    const items = await redis.lrange(LIST_KEY, 0, 99);
    const parsed = items.map(item => {
      try { const obj = JSON.parse(item); if (!obj.id) obj.id = fallbackId(item); return obj; }
      catch { return { id: fallbackId(item), message: item, level: 'info', timestamp: new Date().toISOString(), source: 'unknown', actions: [] }; }
    });
    return NextResponse.json(parsed);
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed', alerts: [] }, { status: 503 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const alert = {
      id: body.id || crypto.randomUUID(),
      message: body.message,
      level: body.level || 'info',
      timestamp: body.timestamp || new Date().toISOString(),
      source: body.source || 'dashboard',
      actions: body.actions || [],
    };
    await redis.lpush(LIST_KEY, JSON.stringify(alert));
    return NextResponse.json({ ok: true, id: alert.id });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { id, action } = await req.json();
    if (action === 'clear_all') {
      await redis.del(LIST_KEY);
      return NextResponse.json({ ok: true });
    }
    // Remove by id: LREM takes exactly that element, so a concurrent writer is never clobbered.
    const items = await redis.lrange(LIST_KEY, 0, -1);
    const raw = items.find(item => {
      try { return (JSON.parse(item).id || fallbackId(item)) === id; } catch { return fallbackId(item) === id; }
    });
    if (raw !== undefined) await redis.lrem(LIST_KEY, 1, raw);
    // Log to audit stream
    try {
      await redis.xadd('audit:log', '*', 'agent', 'dashboard', 'action', action || 'dismiss_alert', 'detail', `Alert ${id} ${action || 'dismissed'}`);
    } catch {}
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
