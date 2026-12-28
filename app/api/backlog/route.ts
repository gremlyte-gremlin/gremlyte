import { NextResponse } from 'next/server';
import { redis } from '@/lib/redis';
import { BACKLOG_INDEX_KEY, isCategory, isStatus, itemKey } from '@/lib/backlog';
import { loadBacklog, writeOrder } from '@/lib/backlog-store';
import { createBacklogItem, moveBacklogItem, promoteBacklogItem, WorkError } from '@/lib/work';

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
    return NextResponse.json(await createBacklogItem(redis, await req.json()));
  } catch (e) {
    if (e instanceof WorkError) return NextResponse.json({ error: e.message }, { status: e.status });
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

    if (body.promote === true) return NextResponse.json({ task: await promoteBacklogItem(redis, id) });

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
    }

    await redis.hset(itemKey(id), updates);
    if (isStatus(body.status)) await moveBacklogItem(redis, id, body.status);
    return NextResponse.json({ id, ...(await redis.hgetall(itemKey(id))) });
  } catch (e) {
    if (e instanceof WorkError) return NextResponse.json({ error: e.message }, { status: e.status });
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
