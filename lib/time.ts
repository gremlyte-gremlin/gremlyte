import { formatDistanceStrict } from 'date-fns';

/** The one relative-time format ("3 minutes ago"); '—' for a missing or invalid timestamp. */
export function relative(iso?: string | null, now = Date.now()): string {
  const d = iso ? new Date(iso) : null;
  return d && Number.isFinite(d.getTime()) ? formatDistanceStrict(d, now, { addSuffix: true }) : '—';
}
