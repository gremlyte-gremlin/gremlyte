// One status vocabulary for OpenClaw (UPPERCASE), Paperclip (lowercase), cron, task and backlog statuses.
export type StatusKey = 'running' | 'idle' | 'pending' | 'warning' | 'error' | 'unknown' | 'paused' | 'done';

export const STATUS: Record<StatusKey, { glyph: string; label: string; color: string }> = {
  running: { glyph: '●', label: 'running', color: 'var(--color-active)' },
  idle: { glyph: '○', label: 'idle', color: 'var(--color-ink-muted)' },
  pending: { glyph: '◐', label: 'pending', color: 'var(--color-warn)' },
  warning: { glyph: '!', label: 'warning', color: 'var(--color-warn)' },
  error: { glyph: '✕', label: 'error', color: 'var(--color-crit)' },
  unknown: { glyph: '?', label: 'unknown', color: 'var(--color-warn)' },
  paused: { glyph: '‖', label: 'paused', color: 'var(--color-ink-muted)' },
  done: { glyph: '✓', label: 'done', color: 'var(--color-good)' },
};

const ALIASES: Record<string, StatusKey> = {
  running: 'running', active: 'running', in_progress: 'running', doing: 'running', executing: 'running',
  idle: 'idle', inactive: 'idle', todo: 'idle', backlog: 'idle', queued: 'idle',
  pending: 'pending', waiting: 'pending', pending_approval: 'pending', in_review: 'pending', blocked: 'pending', scheduled: 'pending',
  warning: 'warning', warn: 'warning',
  error: 'error', failed: 'error', failure: 'error', crit: 'error', rejected: 'error', cancelled: 'error',
  stale: 'unknown', unknown: 'unknown',
  paused: 'paused', suspended: 'paused', disabled: 'paused',
  done: 'done', ok: 'done', success: 'done', succeeded: 'done', completed: 'done', complete: 'done', approved: 'done', healthy: 'done',
};

export function normalizeStatus(s: string | null | undefined): StatusKey {
  const k = (s ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return Object.hasOwn(ALIASES, k) ? ALIASES[k] : 'unknown';
}
