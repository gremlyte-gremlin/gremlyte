// Static registry: no plugin loader.
import type { IngestConfig } from './config.ts';
import type { ConnectorFactory } from './types.ts';
import { ingest } from './builtin/ingest.ts';

export const FACTORIES: Record<string, ConnectorFactory<IngestConfig> | undefined> = { ingest };
