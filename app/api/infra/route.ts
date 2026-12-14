import { NextResponse } from 'next/server';
import { checkInfra, type ServiceStatus } from '@/lib/infra';
import { getConfig, type AppConfig } from '@/lib/connectors/config';

export const dynamic = 'force-dynamic';

type Body = { services: ServiceStatus[]; checkedAt: string };
let cache: { config: AppConfig; at: number; body: Promise<Body> } | undefined;
const TTL_MS = 8_000; // probes take up to 5s each: don't fan out per request

export async function GET() {
  try {
    const config = getConfig();
    if (!cache || cache.config !== config || Date.now() - cache.at >= TTL_MS) {
      cache = {
        config, at: Date.now(), body: checkInfra(config)
          .then(services => ({ services, checkedAt: new Date().toISOString() })),
      };
    }
    return NextResponse.json(await cache.body);
  } catch (e) {
    console.error('[api]', e); return NextResponse.json({ error: 'request failed' }, { status: 500 });
  }
}
