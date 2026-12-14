import { ConfigError, getConfig } from '@/lib/connectors/config';
import { formError, isForm, readFields, seeOther } from '@/lib/forms';
import { deleteInfra, saveInfra } from '@/lib/managed-config';
import { currentUser } from '@/lib/session';
import { settingsHref } from '@/lib/settings-view';

export async function GET() {
  if ((await currentUser())?.role !== 'admin') return Response.json({ error: 'forbidden' }, { status: 403 });
  return Response.json(getConfig().infra, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  if ((await currentUser())?.role !== 'admin') return formError(req, settingsHref('infra'), 'Forbidden.', 403);
  const input = await readFields(req);
  const id = typeof input.id === 'string' && /^[a-f\d-]{36}$/.test(input.id) ? input.id : undefined;
  const action = input.action ?? 'create';
  const mode = action === 'update' ? 'edit' : action === 'delete' ? 'remove' : 'add';
  const error = (message: string, status?: number) => formError(req, settingsHref('infra', { row: id, mode }), message, status);
  if ((await currentUser())?.role !== 'admin') return error('Forbidden.', 403);
  try {
    let result: { row?: string; saved: string };
    switch (action) {
      case 'create': result = { row: saveInfra(input), saved: 'Service added.' }; break;
      case 'update': if (!id) return error('Select an editable service.'); result = { row: saveInfra(input, id), saved: 'Service saved.' }; break;
      case 'delete': if (!id) return error('Select an editable service.'); deleteInfra(id); result = { saved: 'Service removed.' }; break;
      default: return error('Unsupported service action.');
    }
    return isForm(req) ? seeOther(settingsHref('infra', result)) : new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof ConfigError) return error(e.message);
    console.error('[admin/infra] operation failed:', e);
    return error('Could not save the service.', 500);
  }
}
