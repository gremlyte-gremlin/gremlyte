import { ConfigError, getConfig } from '@/lib/connectors/config';
import { formError, isForm, readFields, seeOther } from '@/lib/forms';
import { deleteSource, rotateToken, saveSource, sourceView } from '@/lib/managed-config';
import { agentPrompt } from '@/lib/agent-prompt';
import { AGENT_PAYLOADS } from '@/lib/source-options';
import { currentUser } from '@/lib/session';
import { settingsHref } from '@/lib/settings-view';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function nativeSetupReceipt(value: string) {
  // Render without scripts or fetches: the credential exists only in this POST response.
  const text = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect your agent | Gremlyte</title>
<style>
  :root { color-scheme: light dark; font-family: monospace; }
  main { max-width: 52ch; margin: 2rem auto; padding: 0 1rem; }
  label { display: block; margin-bottom: .5rem; }
  textarea { box-sizing: border-box; width: 100%; font: inherit; }
  a { display: inline-flex; align-items: center; min-height: 44px; }
</style>
</head>
<body>
<main>
<h1>Connect your agent</h1>
<p>Copy this now and paste it into your agent. It contains a private key, and Gremlyte won’t show it again.</p>
<label for="token">Setup prompt</label>
<textarea id="token" readonly autocomplete="off" spellcheck="false" rows="20">${text}</textarea>
<p><a href="/">Continue to dashboard</a></p>
</main>
</body>
</html>`, { status: 201, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function GET() {
  if ((await currentUser())?.role !== 'admin') return json({ error: 'forbidden' }, 403);
  return json(getConfig().connectors.map(sourceView));
}

export async function POST(req: Request) {
  if ((await currentUser())?.role !== 'admin') return json({ error: 'forbidden' }, 403);
  const input = await readFields(req);
  if ((await currentUser())?.role !== 'admin') return json({ error: 'forbidden' }, 403);
  const setup = input.from === 'setup';
  const id = typeof input.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input.id) ? input.id : undefined;
  const action = input.action ?? 'create';
  const mode = action === 'update' ? 'edit' : action === 'delete' ? 'remove' : action === 'rotate' ? 'rotate' : action === 'create' ? 'add' : undefined;
  const kind = action === 'create' && typeof input.kind === 'string' ? input.kind.slice(0, 32) : undefined;
  const error = (message: string, status = 400) => formError(req, settingsHref('sources', { row: id, mode, kind }, setup), message, status);
  const ok = (saved: string, row?: string) => isForm(req) ? seeOther(settingsHref('sources', { row: setup ? undefined : row, saved }, setup)) : json({ ok: true });
  try {
    switch (action) {
      case 'create': {
        const result = saveSource(input);
        // One-time disclosure. Never place credentials in a URL, redirect, or response cache.
        if (result.token && setup && isForm(req)) {
          const origin = req.headers.get('origin');
          const accepts = AGENT_PAYLOADS.filter(p => input[p] === 'on');
          return nativeSetupReceipt(origin && accepts.length
            ? agentPrompt({ origin, token: result.token, id: result.id, name: String(input.name).trim(), accepts }) : result.token);
        }
        return result.token || !isForm(req) ? json(result, 201) : ok('Source added.', result.id);
      }
      case 'update':
        if (!id) return error('Select an editable source.');
        saveSource(input, id);
        return ok('Source saved.', id);
      case 'delete':
        if (!id) return error('Select an editable source.');
        deleteSource(id);
        return ok('Source removed.');
      case 'rotate': {
        if (!id) return error('Select an editable source.');
        const cfg = getConfig().connectors.find(c => c.id === id && c.origin === 'ui');
        if (!cfg) return error('Editable source not found.', 404);
        return json({ id, preset: cfg.preset, token: rotateToken(id), issuedAt: new Date().toISOString() });
      }
      default: return error('Unsupported source action.');
    }
  } catch (e) {
    if (e instanceof ConfigError) return error(e.message);
    console.error('[admin/sources] operation failed:', e);
    return error('Could not save the source.', 502);
  }
}
