import type { ApprovalItem } from '@/lib/connectors/types';

// The pre-hub field names (message, timestamp, actions) are kept as aliases for one release.
export function withLegacyFields(a: ApprovalItem) {
  const resolved = a.state === 'approved' || a.state === 'rejected' || a.state === 'failed' ? a.state : undefined;
  return { ...a, message: a.title, timestamp: a.ts, actions: a.decisions, resolved, resolvedAt: a.decidedAt };
}
