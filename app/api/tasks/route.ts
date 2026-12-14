import { NextResponse } from 'next/server';
import { redis } from '@/lib/redis';

export const dynamic = 'force-dynamic';

const INDEX_KEY = 'tasks:index';

interface TaskRecord {
  id: string;
  title?: string;
  description?: string;
  status?: string;
  priority?: string;
  created_at?: string;
  updated_at?: string;
  assigned_to?: string;
  [key: string]: string | undefined;
}

export async function GET() {
  try {
    const ids = await redis.zrange(INDEX_KEY, 0, -1);
    if (!ids.length) return NextResponse.json([]);
    const tasks = await Promise.all(
      ids.map(async (id) => {
        const data = await redis.hgetall(`task:${id}`);
        return { id, ...data } as TaskRecord;
      })
    );
    return NextResponse.json(tasks.filter((t): t is TaskRecord & { title: string } => Boolean(t.title)));
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 503 });
  }
}

const STATUSES = new Set(['todo', 'doing', 'done']);
const PRIORITIES = new Set(['low', 'normal', 'high']);
const MAX = { title: 200, description: 5000, assigned_to: 100 };

function normalizeString(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, max) || fallback;
}

const taskKey = (id: string) => `task:${id}`;

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const task: Record<string, string> = {
      title: normalizeString(body.title, MAX.title, 'Untitled'),
      description: normalizeString(body.description, MAX.description),
      status: STATUSES.has(body.status) ? body.status : 'todo',
      priority: PRIORITIES.has(body.priority) ? body.priority : 'normal',
      created_at: now,
      updated_at: now,
      assigned_to: normalizeString(body.assigned_to, MAX.assigned_to),
    };
    await redis.hset(taskKey(id), task);
    await redis.zadd(INDEX_KEY, Date.now(), id);
    return NextResponse.json({ id, ...task });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const body = await req.json();
    const id = normalizeString(body.id, 100);
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    if (!(await redis.exists(taskKey(id)))) {
      return NextResponse.json({ error: 'not found' }, { status: 404 });
    }

    const updates: Record<string, string> = { updated_at: new Date().toISOString() };
    if (body.title !== undefined) {
      const title = normalizeString(body.title, MAX.title);
      if (!title) return NextResponse.json({ error: 'title cannot be empty' }, { status: 400 });
      updates.title = title;
    }
    if (body.description !== undefined) updates.description = normalizeString(body.description, MAX.description);
    if (body.assigned_to !== undefined) updates.assigned_to = normalizeString(body.assigned_to, MAX.assigned_to);
    if (body.status !== undefined) {
      if (!STATUSES.has(body.status)) return NextResponse.json({ error: 'invalid status' }, { status: 400 });
      updates.status = body.status;
    }
    if (body.priority !== undefined) {
      if (!PRIORITIES.has(body.priority)) return NextResponse.json({ error: 'invalid priority' }, { status: 400 });
      updates.priority = body.priority;
    }

    await redis.hset(taskKey(id), updates);
    return NextResponse.json({ id, ...(await redis.hgetall(taskKey(id))) });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json();
    const id = normalizeString(body.id, 100);
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    if (!(await redis.exists(taskKey(id)))) {
      return NextResponse.json({ error: 'not found' }, { status: 404 });
    }
    await redis.del(taskKey(id));
    await redis.zrem(INDEX_KEY, id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
