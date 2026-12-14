// Static registry: no plugin loader.
import type { ConnectorFactory } from './types.ts';
import { openclaw } from './builtin/openclaw.ts';
import { paperclip } from './builtin/paperclip.ts';
import { ingest } from './builtin/ingest.ts';
import { redisAlerts } from './builtin/redis-alerts.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const FACTORIES: Record<string, ConnectorFactory<any>> = { openclaw, paperclip, ingest, 'redis-alerts': redisAlerts };
