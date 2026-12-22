import { getDb, insertLogEntry } from '../../../../lib/db.ts';
import { getConfig } from '../../../../lib/connectors/config.ts';
import {
  INGEST_KINDS, MAX_BYTES, applyApprovalDefaults, bearer, parseBatch, resolveIngestToken,
  validateActivity, validateAgent, validateApproval, validateLimits, type IngestKind,
} from '../../../../lib/connectors/ingest.ts';
import { MAX_LIMIT_ALERTS_PER_REQUEST, upsertApproval, upsertIngestAgent, upsertLimits } from '../../../../lib/ingest-store.ts';

export const dynamic = 'force-dynamic';

// POST /api/ingest/{agents|activity|approvals|limits}: docs/connectors.md section 2.
// The source is whatever connector the bearer token belongs to; the body never names it.
export async function POST(req: Request, { params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  // `tasks` has its own route; an encoded path must not fall through to the approvals branch below.
  if (kind === 'tasks' || !(INGEST_KINDS as readonly string[]).includes(kind)) return Response.json({ error: 'not found' }, { status: 404 });

  const config = getConfig();
  const auth = resolveIngestToken(bearer(req.headers.get('authorization')), config);
  if (!auth) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (!auth.accepts.includes(kind as IngestKind)) return Response.json({ error: `this token does not accept ${kind}` }, { status: 403 });

  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BYTES) return Response.json({ error: 'body too large (256KB max)' }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }); }
  const batch = parseBatch(body);
  if ('error' in batch) return Response.json({ error: batch.error }, { status: 400 });

  const db = getDb();
  let accepted = 0;
  let alertBudget = MAX_LIMIT_ALERTS_PER_REQUEST;
  const nowMs = Date.now();
  const rejected: { index: number; error: string }[] = [];
  batch.items.forEach((raw, index) => {
    try {
      if (kind === 'agents') {
        const v = validateAgent(raw);
        if (!v.ok) return void rejected.push({ index, error: v.error });
        upsertIngestAgent(db, auth.tenantId, auth.connectorId, v.value);
      } else if (kind === 'activity') {
        const v = validateActivity(raw);
        if (!v.ok) return void rejected.push({ index, error: v.error });
        const { externalId, before, after, ...e } = v.value;
        insertLogEntry({ ...e, before_value: before, after_value: after, external_id: externalId, source: auth.connectorId, tenant_id: auth.tenantId });
      } else if (kind === 'limits') {
        const v = validateLimits(raw, nowMs);
        if (!v.ok) return void rejected.push({ index, error: v.error });
        alertBudget -= upsertLimits(db, auth.tenantId, auth.connectorId, v.value, insertLogEntry, nowMs, alertBudget);
      } else {
        const v = validateApproval(raw);
        if (!v.ok) return void rejected.push({ index, error: v.error });
        upsertApproval(db, auth.tenantId, auth.connectorId, applyApprovalDefaults(v.value, config, auth));
      }
      accepted++;
    } catch (e) {
      console.error('[ingest]', e);
      rejected.push({ index, error: 'could not store item' });
    }
  });
  return Response.json({ accepted, rejected }, { status: accepted === 0 ? 400 : 200 });
}
