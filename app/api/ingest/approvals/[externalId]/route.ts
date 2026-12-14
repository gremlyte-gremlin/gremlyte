import { getDb } from '../../../../../lib/db.ts';
import { getConfig } from '../../../../../lib/connectors/config.ts';
import { bearer, resolveIngestToken, validateApprovalExternalId } from '../../../../../lib/connectors/ingest.ts';
import { readApprovalStatus } from '../../../../../lib/ingest-store.ts';

export const dynamic = 'force-dynamic';

const json = (body: Record<string, unknown>, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' },
});

export async function GET(req: Request, { params }: { params: Promise<{ externalId: string }> }) {
  try {
    const auth = resolveIngestToken(bearer(req.headers.get('authorization')), getConfig());
    if (!auth) return json({ error: 'unauthorized' }, 401);
    if (!auth.accepts.includes('approvals')) return json({ error: 'this token does not accept approvals' }, 403);

    const { externalId } = await params;
    const id = validateApprovalExternalId(externalId);
    if (!id.ok) return json({ error: id.error }, 400);
    const status = readApprovalStatus(getDb(), auth.tenantId, auth.connectorId, id.value);
    return status ? json(status) : json({ error: 'not found' }, 404);
  } catch (error) {
    console.error('[ingest] approval check-back failed', error);
    return json({ error: 'could not check approval' }, 500);
  }
}
