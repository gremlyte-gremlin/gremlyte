import { readFileSync } from 'node:fs';
import Redis from 'ioredis';

const globalForRedis = globalThis as unknown as { redis: Redis | undefined };

// REDIS_PASSWORD wins; otherwise REDIS_PASSWORD_FILE (the compose stack generates one on first start).
function redisPassword(): string | undefined {
  if (process.env.REDIS_PASSWORD) return process.env.REDIS_PASSWORD;
  const file = process.env.REDIS_PASSWORD_FILE;
  if (!file) return undefined;
  try { return readFileSync(file, 'utf8').trim() || undefined; }
  catch (e) { console.error(`[redis] cannot read REDIS_PASSWORD_FILE: ${(e as Error).message}`); return undefined; }
}

function createRedis() {
  return new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379'),
    password: redisPassword(),
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout: 3000,
  });
}

export const redis = globalForRedis.redis ?? createRedis();

if (process.env.NODE_ENV !== 'production') {
  globalForRedis.redis = redis;
}

export async function redisHealthCheck(): Promise<boolean> {
  try {
    const result = await redis.ping();
    return result === 'PONG';
  } catch {
    return false;
  }
}
