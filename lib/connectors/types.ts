// Pure types (see docs/connectors.md): no next, db or redis imports, so connectors can run
// unchanged inside a future edge agent.
import type { StatusKey } from '../status.ts';

export type Status = StatusKey;

export interface RosterAgent {
  id: string;            // `${source}:${externalId}`
  source: string;        // connector instance id
  team: string;
  name: string;
  role?: string;
  status: Status;        // the hub always sets this via normalizeStatus
  rawStatus?: string;
  task?: string;
  lastSignal?: string;   // ISO. The hub applies STALE: RUNNING with no signal for more than staleAfterMin
  href?: string;         // http(s) or a same-origin path only
  tag?: string;          // <=12 chars, rendered by AgentTag
  color?: 1 | 2 | 3 | 4 | 5 | 6; // index into --color-team-N. Never a CSS string.
  historyKey?: string;   // defaults to id. Legacy keys are kept.
}

export interface ActivityEvent {
  id: string; source: string; agent: string; ts: string;
  action?: string; detail?: string; model?: string;
  status: 'completed' | 'failed' | 'error' | 'blocked' | string;
  consequential?: boolean;
  resource?: { type?: string; id?: string };
  reasoning?: string; before?: string; after?: string;
}

export type SideEffect = 'none' | 'external' | 'irreversible';

export interface ApprovalItem {
  id: string; source: string; ts: string;
  title: string;
  kind: 'generic' | 'social_post' | string;
  level?: 'info' | 'warn' | 'critical' | 'draft';
  body?: string;
  fields?: Record<string, string | number | boolean | null>;
  media?: { url: string; alt?: string }[];
  state: 'pending' | 'deciding' | 'approved' | 'rejected' | 'failed' | 'expired';
  decisions: ('approve' | 'reject')[];
  sideEffect: SideEffect;
  confirmText?: string;
  result?: string;
  decidedAt?: string;
  expiresAt?: string;   // a pending item past this is 'expired': nobody decided, and nobody can any more
  revision?: string;    // fingerprint of the content shown; an approve must send it back
  resettable?: boolean; // deciding for longer than the stale threshold: safe to offer Reset
  claimedAt?: string;   // when a decision took the claim; set while state is 'deciding'
}

export interface DecideResult {
  state: 'approved' | 'rejected' | 'failed' | 'deciding';
  result?: string;
}

export interface ConnectorCtx {
  tenantId: string;
  instanceId: string;
  fetch: typeof fetch;           // wrapped: default timeout, redirect:'error', no-store
  secret(name: string): string;  // throws if unset
  log(msg: string): void;
  stateStore?: { get(key: string): Promise<Record<string, string> | null> };
  /** Rows posted via /api/ingest/*, injected by the hub for `ingest` connectors. */
  store?: IngestStore;
  /** Redis list access for `redis-alerts`, injected by the hub. `replace` is an atomic compare-and-set (LSET). */
  alertStore?: { range(key: string, limit: number): Promise<string[]>; replace(key: string, oldRaw: string, newRaw: string): Promise<boolean> };
}

export interface IngestStore {
  agents(source: string): Promise<AgentRow[]>;
  approvals(source: string): Promise<ApprovalItem[]>;
}

/** An error whose message is safe to show in the UI (no URLs, tokens or upstream bodies). */
export class ConnectorError extends Error {
  constructor(message: string) { super(message); this.name = 'ConnectorError'; }
}

/** The decision cannot be taken because the item changed or is gone (hub answers 409). */
export class ConflictError extends ConnectorError {
  constructor(message: string) { super(message); this.name = 'ConflictError'; }
}
/** The request provably never left (refused / unresolvable host): the hub releases the claim so the item can be retried. */
export class NotSentError extends ConnectorError {
  constructor(message: string) { super(message); this.name = 'NotSentError'; }
}
/** The connector is not configured to do this (hub reverts the claim and answers 503). */
export class NotConfiguredError extends ConnectorError {
  constructor(message: string) { super(message); this.name = 'NotConfiguredError'; }
}

export type AgentRow = Omit<RosterAgent, 'status'> & { rawStatus: string };
/** `warnings` reports partial failure (e.g. one Paperclip company down) alongside the rows that did load. */
export type AgentListResult = AgentRow[] | { agents: AgentRow[]; warnings: string[] };

export interface Connector {
  id: string; kind: string;
  capabilities: {
    agents?:    { list(ctx: ConnectorCtx): Promise<AgentListResult> };
    activity?:  { list(ctx: ConnectorCtx, o: { limit: number }): Promise<ActivityEvent[]> };
    approvals?: {
      list?(ctx: ConnectorCtx): Promise<ApprovalItem[]>;
      decide?(ctx: ConnectorCtx, item: ApprovalItem, d: 'approve' | 'reject', reason?: string): Promise<DecideResult>;
      timeoutMs?: number;
    };
  };
}
export type ConnectorFactory<C = unknown> = (cfg: C, ctx: ConnectorCtx) => Connector;
