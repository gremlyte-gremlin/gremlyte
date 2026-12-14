// Backlog domain model + seed data.
//
// Storage lives in the existing Gremlyte Redis instance, same shape as
// the task board (sorted set for ordering + one hash per item):
//
//   backlog:index        ZSET   score = manual priority rank (lower = higher priority)
//   backlog:<id>         HASH   title, description, category, status, created_at, updated_at
//   backlog:seeded       STRING sentinel so the initial seed only ever runs once
//
// Ordering is explicitly manual — the operator drags items forward, so we never
// re-sort on the server. Scores are rewritten densely (0..n-1) on every reorder,
// which keeps the ordering readable in redis-cli and avoids float drift.

export const BACKLOG_INDEX_KEY = 'backlog:index';
export const BACKLOG_SEEDED_KEY = 'backlog:seeded';

export const BACKLOG_STATUSES = ['backlog', 'in-progress', 'done'] as const;
export type BacklogStatus = (typeof BACKLOG_STATUSES)[number];

export const BACKLOG_CATEGORIES = [
  'side-project',
  'business',
  'infra',
  'research',
  'ft-job',
] as const;
export type BacklogCategory = (typeof BACKLOG_CATEGORIES)[number];

export interface BacklogItem {
  id: string;
  title: string;
  description: string;
  category: string;
  status: string;
  created_at?: string;
  updated_at?: string;
}

export function isStatus(value: unknown): value is BacklogStatus {
  return typeof value === 'string' && (BACKLOG_STATUSES as readonly string[]).includes(value);
}

export function isCategory(value: unknown): value is BacklogCategory {
  return typeof value === 'string' && (BACKLOG_CATEGORIES as readonly string[]).includes(value);
}

export function itemKey(id: string): string {
  return `backlog:${id}`;
}

/** Initial contents for a fresh install. Empty on purpose: the backlog is whatever you add. */
export const BACKLOG_SEED: Array<Pick<BacklogItem, 'title' | 'description' | 'category' | 'status'>> = [];
