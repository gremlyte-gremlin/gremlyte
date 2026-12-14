import { NextResponse } from 'next/server';
import { redis } from '@/lib/redis';
import { BACKLOG_INDEX_KEY, isCategory, isStatus, itemKey } from '@/lib/backlog';
import { loadBacklog, writeOrder } from '@/lib/backlog-store';

export const dynamic = 'force-dynamic';

function normalizeString(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export async function GET() {
  try {
    return NextResponse.json(await loadBacklog());
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 503 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const title = normalizeString(body.title);
    if (!title) return NextResponse.json({ error: 'title is required' }, { status: 400 });

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const item: Record<string, string> = {
      title,
      description: normalizeString(body.description),
      category: isCategory(body.category) ? body.category : 'side-project',
      status: isStatus(body.status) ? body.status : 'backlog',
      created_at: now,
      updated_at: now,
    };

    await redis.hset(itemKey(id), item);
    // New items land at the bottom of the priority order.
    const lowest = await redis.zrevrange(BACKLOG_INDEX_KEY, 0, 0, 'WITHSCORES');
    const nextScore = lowest.length === 2 ? Number(lowest[1]) + 1 : 0;
    await redis.zadd(BACKLOG_INDEX_KEY, nextScore, id);

    return NextResponse.json({ id, ...item });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const body = await req.json();
    const id = normalizeString(body.id);
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
    if (!(await redis.exists(itemKey(id)))) {
      return NextResponse.json({ error: 'not found' }, { status: 404 });
    }

    const updates: Record<string, string> = { updated_at: new Date().toISOString() };

    if (body.title !== undefined) {
      const title = normalizeString(body.title);
      if (!title) return NextResponse.json({ error: 'title cannot be empty' }, { status: 400 });
      updates.title = title;
    }
    if (body.description !== undefined) {
      updates.description = normalizeString(body.description);
    }
    if (body.category !== undefined) {
      if (!isCategory(body.category)) {
        return NextResponse.json({ error: 'invalid category' }, { status: 400 });
      }
      updates.category = body.category;
    }
    if (body.status !== undefined) {
      if (!isStatus(body.status)) {
        return NextResponse.json({ error: 'invalid status' }, { status: 400 });
      }
      updates.status = body.status;
    }

    await redis.hset(itemKey(id), updates);
    return NextResponse.json({ id, ...(await redis.hgetall(itemKey(id))) });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}

/** Reorder: accepts the full ordered id list and rewrites the index. */
export async function PATCH(req: Request) {
  try {
    const body = await req.json();
    if (!Array.isArray(body.order) || body.order.some((id: unknown) => typeof id !== 'string')) {
      return NextResponse.json({ error: 'order must be an array of ids' }, { status: 400 });
    }

    const known = new Set(await redis.zrange(BACKLOG_INDEX_KEY, 0, -1));
    const ordered = (body.order as string[]).filter((id) => known.has(id));
    // Anything the client did not know about keeps its position at the end.
    const missing = [...known].filter((id) => !ordered.includes(id));
    await writeOrder([...ordered, ...missing]);

    return NextResponse.json({ ok: true, count: ordered.length + missing.length });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json();
    const id = normalizeString(body.id);
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    await redis.del(itemKey(id));
    await redis.zrem(BACKLOG_INDEX_KEY, id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
