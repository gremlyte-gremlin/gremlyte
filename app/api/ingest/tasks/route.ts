import { getConfig } from '../../../../lib/connectors/config.ts';
import { bearer, MAX_BYTES, resolveIngestToken, type IngestAuth } from '../../../../lib/connectors/ingest.ts';
import { getDb, insertLogEntry } from '../../../../lib/db.ts';
import { listAssignees } from '../../../../lib/ingest-store.ts';
import { redis } from '../../../../lib/redis.ts';
import { agentCreate, agentList, agentUpdate, resolveAssignee, WorkError } from '../../../../lib/work.ts';

export const dynamic = 'force-dynamic';

const FIELDS = ['id', 'title', 'description', 'status', 'priority', 'assigned_to'];
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function handle(req: Request, run: (auth: IngestAuth) => Promise<Response>) {
  const auth = resolveIngestToken(bearer(req.headers.get('authorization')), getConfig());
  if (!auth) return json({ error: 'unauthorized' }, 401);
  if (!auth.accepts.includes('tasks')) return json({ error: 'this token does not accept tasks' }, 403);
  try { return await run(auth); } catch (e) {
    if (e instanceof WorkError) return json({ error: e.message }, e.status);
    console.error('[ingest/tasks]', e);
    return json({ error: 'request failed' }, 503);
  }
}

/** GET /api/ingest/tasks?status=todo&mine=1: open work, or one lane. */
export function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  return handle(req, async auth => json({
    tasks: await agentList(redis, { status: params.get('status') ?? undefined, mine: ['1', 'true'].includes(params.get('mine') ?? '') },
      listAssignees(getDb(), getConfig()).filter(a => a.source === auth.connectorId).map(a => a.id)),
  }));
}

/** POST /api/ingest/tasks: one item. With an `id` it updates that item; without one it adds a new one. */
export function POST(req: Request) {
  return handle(req, async auth => {
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BYTES) return json({ error: 'body too large (256KB max)' }, 413);
    let body: Record<string, unknown> | null;
    try { body = JSON.parse(text); } catch { return json({ error: 'invalid JSON' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'send one JSON object' }, 400);
    const unknown = Object.keys(body).find(key => !FIELDS.includes(key));
    if (unknown) return json({ error: `unknown field "${unknown.slice(0, 60)}"; use ${FIELDS.join(', ')}` }, 400);
    body = resolveAssignee(body, listAssignees(getDb(), getConfig()));
    const update = body.id !== undefined;
    const task = update ? await agentUpdate(redis, body.id, body, auth.connectorId) : await agentCreate(redis, body, auth.connectorId);
    insertLogEntry({ agent: auth.connectorId, action: update ? 'task updated' : 'task added', detail: `${task.title} (${task.status})`,
      status: 'completed', source: auth.connectorId, tenant_id: auth.tenantId });
    return json({ task }, update ? 200 : 201);
  });
}
