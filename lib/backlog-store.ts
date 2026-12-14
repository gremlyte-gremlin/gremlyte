// Server-side Redis access for the backlog. Shared by the /backlog page (for
// its initial server render) and the /api/backlog route (for client mutations),
// so the seed-on-first-run logic only exists in one place.

import { redis } from '@/lib/redis';
import {
  BACKLOG_INDEX_KEY,
  BACKLOG_SEED,
  BACKLOG_SEEDED_KEY,
  BacklogItem,
  itemKey,
} from '@/lib/backlog';

/**
 * One-time seed from the old markdown backlog. Guarded by a sentinel key so an
 * intentionally emptied backlog does not silently repopulate itself.
 */
export async function seedIfFirstRun(): Promise<void> {
  const alreadySeeded = await redis.exists(BACKLOG_SEEDED_KEY);
  if (alreadySeeded) return;

  const now = new Date().toISOString();

  // Backlog already has content from somewhere else — mark seeded, change nothing.
  if ((await redis.zcard(BACKLOG_INDEX_KEY)) > 0) {
    await redis.set(BACKLOG_SEEDED_KEY, now);
    return;
  }

  const pipeline = redis.pipeline();
  BACKLOG_SEED.forEach((item, i) => {
    const id = crypto.randomUUID();
    pipeline.hset(itemKey(id), { ...item, created_at: now, updated_at: now });
    pipeline.zadd(BACKLOG_INDEX_KEY, i, id);
  });
  pipeline.set(BACKLOG_SEEDED_KEY, now);
  await pipeline.exec();
}

/** Items in manual priority order (index 0 = highest priority). */
export async function loadBacklog(): Promise<BacklogItem[]> {
  await seedIfFirstRun();

  const ids = await redis.zrange(BACKLOG_INDEX_KEY, 0, -1);
  if (!ids.length) return [];

  const items = await Promise.all(
    ids.map(async (id) => ({ id, ...(await redis.hgetall(itemKey(id))) }) as BacklogItem)
  );

  // Drop orphaned index entries (hash gone but id still listed).
  return items.filter((item) => Boolean(item.title));
}

/** Rewrite the index densely (0..n-1) so ordering stays readable and drift-free. */
export async function writeOrder(ids: string[]): Promise<void> {
  const pipeline = redis.pipeline();
  pipeline.del(BACKLOG_INDEX_KEY);
  ids.forEach((id, i) => pipeline.zadd(BACKLOG_INDEX_KEY, i, id));
  await pipeline.exec();
}
