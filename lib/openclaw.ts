// Gateway / Ollama health probes only. Agents live in lib/connectors/builtin/openclaw.ts.
import { getHub } from '@/lib/connectors/hub';
import type { OpenClawConfig } from '@/lib/connectors/config';


/** null = not configured (the header hides the dot). */
export async function openClawHealthCheck(): Promise<boolean | null> {
  const inst = getHub().of('openclaw')[0];
  if (!inst) return null;
  try {
    const res = await inst.ctx.fetch(`${(inst.cfg as OpenClawConfig).baseUrl}/health`, { signal: AbortSignal.timeout(5000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

export async function ollamaHealthCheck(): Promise<boolean | null> {
  const base = process.env.OLLAMA_BASE_URL?.trim().replace(/\/+$/, '');
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}
