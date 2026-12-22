import { NextResponse } from 'next/server';
import { redis } from '@/lib/redis';
import { createTask, listTasks, TASK_INDEX_KEY, taskKey, updateTask, WorkError } from '@/lib/work';

export const dynamic = 'force-dynamic';

function failed(e: unknown, status = 500) {
  if (e instanceof WorkError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error('[api]', e);
  return NextResponse.json({ error: 'request failed' }, { status });
}

export async function GET() {
  try { return NextResponse.json(await listTasks(redis)); } catch (e) { return failed(e, 503); }
}

export async function POST(req: Request) {
  try { return NextResponse.json(await createTask(redis, await req.json())); } catch (e) { return failed(e); }
}

export async function PUT(req: Request) {
  try {
    const body = await req.json();
    if (typeof body.id !== 'string' || !body.id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    return NextResponse.json(await updateTask(redis, body.id, body));
  } catch (e) { return failed(e); }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json();
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    if (!(await redis.exists(taskKey(id)))) {
      return NextResponse.json({ error: 'not found' }, { status: 404 });
    }
    await redis.del(taskKey(id));
    await redis.zrem(TASK_INDEX_KEY, id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
