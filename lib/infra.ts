// Infra page probes: the built-in services plus the config's `infra:` list (URLs come from config only).
import type { AppConfig } from '@/lib/connectors/config';
import { outboundFetch } from './outbound';
import { redisHealthCheck } from '@/lib/redis';

import type { ServiceStatus } from './infra-selection';
export type { ServiceStatus } from './infra-selection';

async function probe(id: string, name: string, check: () => Promise<boolean | null>): Promise<ServiceStatus | null> {
  const start = Date.now();
  const ok = await check().catch(() => false);
  return ok === null ? null : { id, name, ok, ms: Date.now() - start }; // null = not configured: not shown
}

async function httpUp(url: string): Promise<boolean> {
  try {
    const res = await outboundFetch(url, { redirect: 'manual' });
    await res.body?.cancel();
    return res.status > 0 && res.status < 400;
  } catch {
    return false;
  }
}

async function ollamaHealthCheck(): Promise<boolean | null> {
  const base = process.env.OLLAMA_BASE_URL?.trim().replace(/\/+$/, '');
  if (!base) return null;
  const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  await res.body?.cancel();
  return res.ok;
}

export async function checkInfra(config: AppConfig): Promise<ServiceStatus[]> {
  const results = await Promise.all([
    probe('builtin:redis', 'Redis', redisHealthCheck),
    probe('builtin:ollama', 'Ollama', ollamaHealthCheck),
    ...config.infra.map(s => probe(s.id ? `managed:${s.id}` : `config:${s.name.toLowerCase()}`, s.name, () => httpUp(s.url))),
  ]);
  return results.filter((r): r is ServiceStatus => r !== null);
}
