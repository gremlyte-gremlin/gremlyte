// SQLite storage for pushed data. Takes a DatabaseSync so tests can use an in-memory DB.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DECIDING_RESET_MS } from './connectors/merge.ts';
import { mergeState, readableResult, type IngestAgent, type IngestApproval, type IngestLimits, type PlanLimitsAccount } from './connectors/ingest.ts';
import type { AgentRow, ApprovalItem } from './connectors/types.ts';

import { relative } from './time.ts';

export const LIMITS_STALE_AFTER_MIN = 15;
export const MAX_LIMIT_ALERTS_PER_REQUEST = 20;
const LIMITS_STALE_AFTER_MS = LIMITS_STALE_AFTER_MIN * 60_000;

export function initIngestSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS approvals (
      tenant_id    TEXT NOT NULL DEFAULT 'self',
      source       TEXT NOT NULL,
      external_id  TEXT NOT NULL,
      kind         TEXT NOT NULL DEFAULT 'generic',
      title        TEXT NOT NULL,
      body         TEXT,
      fields       TEXT,
      media        TEXT,
      level        TEXT,
      state        TEXT NOT NULL DEFAULT 'pending',
      decisions    TEXT NOT NULL DEFAULT '["approve","reject"]',
      side_effect  TEXT NOT NULL DEFAULT 'none',
      confirm_text TEXT,
      result       TEXT,
      created_at   TEXT NOT NULL,
      decided_at   TEXT,
      updated_at   TEXT NOT NULL,
      claimed_at   TEXT,
      human_decision TEXT,
      expires_at   TEXT,
      UNIQUE (tenant_id, source, external_id)
    );
    CREATE INDEX IF NOT EXISTS idx_approvals_state ON approvals(tenant_id, source, state, updated_at);

    CREATE TABLE IF NOT EXISTS ingest_agents (
      tenant_id   TEXT NOT NULL DEFAULT 'self',
      source      TEXT NOT NULL,
      external_id TEXT NOT NULL,
      team        TEXT,
      name        TEXT NOT NULL,
      role        TEXT,
      status      TEXT NOT NULL,
      task        TEXT,
      last_signal TEXT NOT NULL,
      href        TEXT,
      tag         TEXT,
      color       INTEGER,
      updated_at  TEXT NOT NULL,
      UNIQUE (tenant_id, source, external_id)
    );

    CREATE TABLE IF NOT EXISTS plan_limits (
      tenant_id    TEXT NOT NULL,
      provider     TEXT NOT NULL,
      account      TEXT NOT NULL,
      source       TEXT NOT NULL,
      plan         TEXT,
      host         TEXT,
      error        TEXT,
      windows      TEXT NOT NULL,
      fetched_at   TEXT NOT NULL,
      last_good_at TEXT,
      updated_at   TEXT NOT NULL,
      alerted      TEXT NOT NULL DEFAULT '{}',
      UNIQUE (tenant_id, provider, account)
    );
  `);
  // claimed_at (when a decision claimed the row) drives the stuck-`deciding` reset: updated_at is bumped by every re-post.
  const cols = db.prepare(`PRAGMA table_info(approvals)`).all();
  if (!cols.some(c => c.name === 'claimed_at')) db.exec(`ALTER TABLE approvals ADD COLUMN claimed_at TEXT`);
  if (!cols.some(c => c.name === 'human_decision')) db.exec(`ALTER TABLE approvals ADD COLUMN human_decision TEXT`);
  if (!cols.some(c => c.name === 'expires_at')) db.exec(`ALTER TABLE approvals ADD COLUMN expires_at TEXT`);
  // Rows stuck in `deciding` before the column existed: count from their last update, never from the epoch.
  db.exec(`UPDATE approvals SET claimed_at = updated_at WHERE state='deciding' AND claimed_at IS NULL`);
  if (!db.prepare('PRAGMA table_info(plan_limits)').all().some(c => c.name === 'alerted')) {
    // Keep already-hot windows from firing again on the first report after upgrade.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE plan_limits ADD COLUMN alerted TEXT NOT NULL DEFAULT '{}';
      UPDATE plan_limits SET alerted = (
        SELECT json_group_object(value->>'key',
          CASE WHEN (value->>'usedPct') >= 100 THEN json_object('90', last_good_at, '100', last_good_at)
               ELSE json_object('90', last_good_at) END)
        FROM json_each(windows)
        WHERE (value->>'usedPct') >= 90
      ) WHERE last_good_at IS NOT NULL AND json_valid(windows);
      COMMIT;
    `);
  }
}

interface Row {
  source: string; external_id: string; kind: string; title: string; body: string | null; fields: string | null; media: string | null;
  level: string | null; state: string; decisions: string; side_effect: string; confirm_text: string | null; result: string | null;
  created_at: string; decided_at: string | null; updated_at: string; claimed_at: string | null; expires_at: string | null;
}

const json = <T>(s: string | null, dflt: T): T => { try { return s ? (JSON.parse(s) as T) : dflt; } catch { return dflt; } };

/** Expiry is worked out on read, so no job has to run on time. Only an undecided row can expire. */
const isExpired = (r: { state: string; expires_at: string | null }, nowMs: number) =>
  r.state === 'pending' && r.expires_at !== null && Date.parse(r.expires_at) <= nowMs;

type Content = Pick<Row, 'kind' | 'title' | 'body' | 'fields' | 'media' | 'level' | 'side_effect' | 'confirm_text'>;
/** Fingerprint of everything the source wrote that a human decides on. Not the expiry: extending it changes nothing they read. */
const revisionOf = (r: Content) => createHash('sha256')
  .update(JSON.stringify([r.kind, r.title, r.body, r.fields, r.media, r.level, r.side_effect, r.confirm_text])).digest('hex').slice(0, 32);

function hasRevision(db: DatabaseSync, tenant: string, source: string, externalId: string, revision: string): boolean {
  const row = db.prepare('SELECT * FROM approvals WHERE tenant_id=? AND source=? AND external_id=?').get(tenant, source, externalId) as unknown as Row | undefined;
  return row !== undefined && revisionOf(row) === revision;
}

function toItem(r: Row, nowMs: number): ApprovalItem {
  const expired = isExpired(r, nowMs);
  const fields = json<Record<string, string | number | boolean | null>>(r.fields, {});
  // Keep absent values out of the displayed fields.
  for (const k of Object.keys(fields)) if (fields[k] === null) delete fields[k];
  return {
    id: `${r.source}:${r.external_id}`, source: r.source, ts: r.created_at, title: r.title, kind: r.kind,
    level: (r.level ?? undefined) as ApprovalItem['level'], body: r.body ?? undefined,
    fields: Object.keys(fields).length ? fields : undefined, media: json(r.media, []),
    state: expired ? 'expired' : r.state as ApprovalItem['state'], decisions: expired ? [] : json(r.decisions, []),
    expiresAt: r.expires_at ?? undefined, revision: revisionOf(r),
    sideEffect: r.side_effect as ApprovalItem['sideEffect'], confirmText: r.confirm_text ?? undefined,
    result: readableResult(r.result), decidedAt: r.decided_at ?? undefined, claimedAt: r.claimed_at ?? undefined,
    resettable: r.state === 'deciding' && nowMs - Date.parse(r.claimed_at ?? '') > DECIDING_RESET_MS,
  };
}

const TERMINAL = new Set(['approved', 'rejected', 'failed']);

type HumanDecision = {
  decision: 'approve' | 'reject'; state: 'approved' | 'rejected' | 'failed'; result?: string; decidedAt: string;
};

/** Only the dashboard sets a decision snapshot; reopening a failed row clears it. */
export function readApprovalStatus(db: DatabaseSync, tenant: string, source: string, externalId: string, nowMs = Date.now()) {
  const row = db.prepare('SELECT state, human_decision, updated_at, expires_at FROM approvals WHERE tenant_id=? AND source=? AND external_id=?')
    .get(tenant, source, externalId) as { state: ApprovalItem['state']; human_decision: string | null; updated_at: string; expires_at: string | null } | undefined;
  if (!row) return null;
  const expired = row.expires_at !== null && Date.parse(row.expires_at) <= nowMs;
  const human = json<HumanDecision | null>(row.human_decision, null);
  const state = human?.state ?? (row.state === 'deciding' ? 'deciding' : expired ? 'expired' : 'pending');
  return { externalId, state, decision: human?.decision, result: readableResult(human?.result),
    decidedAt: human?.decidedAt, updatedAt: row.updated_at, expiresAt: row.expires_at ?? undefined,
    sourceState: row.state !== state && !(state === 'expired' && row.state === 'pending') ? row.state : undefined };
}

/** Missing or unparseable = "just claimed": never release on bad data. */
const claimedMs = (iso: string | null | undefined, nowMs: number) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : nowMs; };

export function upsertApproval(db: DatabaseSync, tenant: string, source: string, a: IngestApproval, nowMs = Date.now(), createOnly = false): boolean {
  const now = new Date(nowMs).toISOString();
  const ex = db.prepare(`SELECT state, claimed_at, updated_at FROM approvals WHERE tenant_id=? AND source=? AND external_id=?`).get(tenant, source, a.externalId) as { state: string; claimed_at: string | null; updated_at: string } | undefined;
  const state = mergeState(ex && { state: ex.state, claimedAtMs: claimedMs(ex.claimed_at ?? ex.updated_at, nowMs) }, a.state, nowMs);
  const decisions = state === 'pending' ? a.decisions : [];
  // Content is frozen from the moment a decision claims it until the source reopens the request, so what was
  // approved is what stays on record.
  const content = ['kind', 'title', 'body', 'fields', 'media', 'level', 'side_effect', 'confirm_text'].map(c => `
      ${c}=CASE WHEN (approvals.human_decision IS NOT NULL AND NOT (approvals.state='failed' AND excluded.state='pending'))
        OR (approvals.state='deciding' AND excluded.state<>'pending') THEN approvals.${c} ELSE excluded.${c} END,`).join('');
  const write = db.prepare(`
    INSERT INTO approvals (tenant_id, source, external_id, kind, title, body, fields, media, level, state, decisions, side_effect, confirm_text, result, created_at, decided_at, updated_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, source, external_id) ${createOnly ? 'DO NOTHING' : `DO UPDATE SET${content}
      state=excluded.state, decisions=excluded.decisions,
      human_decision=CASE WHEN approvals.state='failed' AND excluded.state='pending' THEN NULL ELSE approvals.human_decision END,
      result=COALESCE(excluded.result, approvals.result),
      decided_at=CASE WHEN excluded.state IN ('approved','rejected','failed') THEN COALESCE(approvals.decided_at, excluded.updated_at) ELSE approvals.decided_at END,
      claimed_at=CASE WHEN excluded.state='deciding' THEN COALESCE(approvals.claimed_at, approvals.updated_at) ELSE NULL END,
      expires_at=COALESCE(excluded.expires_at, approvals.expires_at),
      updated_at=excluded.updated_at`}`)
    .run(tenant, source, a.externalId, a.kind, a.title, a.body ?? null, a.fields ? JSON.stringify(a.fields) : null, JSON.stringify(a.media), a.level ?? null,
      state, JSON.stringify(decisions), a.sideEffect ?? 'none', a.confirmText ?? null, a.result ?? null, a.ts ?? now, TERMINAL.has(state) ? now : null, now, a.expiresAt ?? null);
  return Number(write.changes) === 1;
}

/** Open items (pending/deciding) in full plus the 200 most recent decided or expired ones. */
export function listApprovalItems(db: DatabaseSync, tenant: string, source: string, nowMs = Date.now()): ApprovalItem[] {
  // Stored times are all toISOString(), so they compare as text.
  const now = new Date(nowMs).toISOString();
  const open = `(state='deciding' OR (state='pending' AND (expires_at IS NULL OR expires_at > ?)))`;
  // SAFETY: the SELECT reads the full approvals row declared in initIngestSchema.
  const q = (where: string, limit: number) => db.prepare(`SELECT * FROM approvals WHERE tenant_id=? AND source=? AND ${where} ORDER BY created_at DESC, external_id DESC LIMIT ?`).all(tenant, source, now, limit) as unknown as Row[];
  return [...q(open, 1000), ...q(`NOT ${open}`, 200)].map(r => toItem(r, nowMs));
}

/**
 * The atomic claim: exactly one caller gets `true` for a pending, unexpired item, so a double-click fires one upstream call.
 * With `revision`, the content must still match it: node:sqlite is synchronous, so no re-post runs between the read and the claim.
 */
export function claimApproval(db: DatabaseSync, tenant: string, source: string, externalId: string, nowMs = Date.now(), revision?: string): boolean {
  const now = new Date(nowMs).toISOString();
  if (revision !== undefined && !hasRevision(db, tenant, source, externalId, revision)) return false;
  const r = db.prepare(`UPDATE approvals SET state='deciding', claimed_at=?, updated_at=? WHERE tenant_id=? AND source=? AND external_id=? AND state='pending'
      AND (expires_at IS NULL OR expires_at > ?)`)
    .run(now, now, tenant, source, externalId, now);
  return Number(r.changes) === 1;
}

/**
 * Record the outcome of a claimed decision. `deciding` keeps the claim (outcome unknown); `pending` releases it.
 * With `revision`, returns false and writes nothing if the source closed and replaced the request meanwhile:
 * a decision only ever covers the content it was made on.
 */
export function finishApproval(db: DatabaseSync, tenant: string, source: string, externalId: string, state: 'approved' | 'rejected' | 'failed' | 'deciding' | 'pending', result?: string, nowMs = Date.now(),
  decision?: HumanDecision['decision'], revision?: string): boolean {
  if (revision !== undefined && !hasRevision(db, tenant, source, externalId, revision)) return false;
  const now = new Date(nowMs).toISOString();
  const human: HumanDecision | undefined = decision && state !== 'pending' && state !== 'deciding' ? {
    decision, state: (state === 'approved' && decision !== 'approve') || (state === 'rejected' && decision !== 'reject') ? 'failed' : state,
    result, decidedAt: now,
  } : undefined;
  db.prepare(`UPDATE approvals SET state=?, result=COALESCE(?, result), decisions=CASE WHEN ? IN ('approved','rejected','failed') THEN '[]' ELSE decisions END,
                  decided_at=CASE WHEN ? IN ('approved','rejected','failed') THEN ? ELSE decided_at END,
                  claimed_at=CASE WHEN ? = 'deciding' THEN claimed_at ELSE NULL END, updated_at=?,
                  human_decision=COALESCE(?, human_decision)
              WHERE tenant_id=? AND source=? AND external_id=?`)
    .run(state, result ?? null, state, state, now, state, now, human ? JSON.stringify(human) : null, tenant, source, externalId);
  return true;
}

export function upsertIngestAgent(db: DatabaseSync, tenant: string, source: string, a: IngestAgent, nowMs = Date.now()): void {
  const now = new Date(nowMs).toISOString();
  db.prepare(`
    INSERT INTO ingest_agents (tenant_id, source, external_id, team, name, role, status, task, last_signal, href, tag, color, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, source, external_id) DO UPDATE SET
      team=excluded.team, name=excluded.name, role=excluded.role, status=excluded.status, task=excluded.task,
      last_signal=excluded.last_signal, href=excluded.href, tag=excluded.tag, color=excluded.color, updated_at=excluded.updated_at`)
    .run(tenant, source, a.externalId, a.team ?? null, a.name, a.role ?? null, a.status, a.task ?? null, a.lastSignal ?? now, a.href ?? null, a.tag ?? null, a.color ?? null, now);
}

type LimitsRow = {
  provider: string; account: string; source: string; plan: string | null; host: string | null;
  error: string | null; windows: string; fetched_at: string; last_good_at: string | null; alerted: string;
};

type LimitAlert = { agent: 'limits'; action: 'plan limit'; status: 'warning' | 'error'; detail: string; tenant_id: string; source: string };

type Fired = Partial<Record<90 | 100, string>>;

function limitAlerts(a: IngestLimits, alerted: Map<string, Fired>, nowMs: number, budget: number, tenant: string, source: string): LimitAlert[] {
  const entries: LimitAlert[] = [];
  for (const w of a.windows) {
    if (w.usedPct < 90) {
      alerted.delete(w.key);
      continue;
    }
    const fired = alerted.get(w.key) ?? {};
    for (const [threshold, status] of [[90, 'warning'], [100, 'error']] as const) {
      if (w.usedPct < threshold || fired[threshold]) continue;
      // Consume the crossing even if capped: don't turn future reports into a backlog of old alerts.
      fired[threshold] = a.fetchedAt;
      if (entries.length >= budget) continue;
      const resets = w.resetsAt && Date.parse(w.resetsAt) > nowMs ? ` · resets ${relative(w.resetsAt, nowMs)}` : '';
      entries.push({ agent: 'limits', action: 'plan limit', status, source, tenant_id: tenant,
        detail: `${a.provider} (${a.account}) ${w.label} at ${Math.round(w.usedPct)}%${resets}` });
    }
    alerted.set(w.key, fired);
  }
  return entries;
}

export function upsertLimits(db: DatabaseSync, tenant: string, source: string, a: IngestLimits, writeActivity: (entry: LimitAlert) => void,
  nowMs = Date.now(), alertBudget = MAX_LIMIT_ALERTS_PER_REQUEST): number {
  // Serialize the old-state read, replacement and activity writes, including across processes.
  db.exec('BEGIN IMMEDIATE');
  try {
    const ex = db.prepare('SELECT * FROM plan_limits WHERE tenant_id=? AND provider=? AND account=?')
      .get(tenant, a.provider, a.account) as LimitsRow | undefined;
    const freshGood = ex?.last_good_at && !ex.error && nowMs - Date.parse(ex.last_good_at) <= LIMITS_STALE_AFTER_MS;
    if (ex && (a.fetchedAt <= ex.fetched_at || (a.error && freshGood))) {
      db.exec('COMMIT');
      return 0;
    }

    const alerted = new Map(Object.entries(json<Record<string, Fired>>(ex?.alerted ?? null, {})));
    const entries = a.error ? [] : limitAlerts(a, alerted, nowMs, alertBudget, tenant, source);
    db.prepare(`
      INSERT INTO plan_limits (tenant_id, provider, account, source, plan, host, error, windows, fetched_at, last_good_at, updated_at, alerted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, provider, account) DO UPDATE SET
        source=excluded.source, plan=excluded.plan, host=excluded.host, error=excluded.error,
        windows=excluded.windows, fetched_at=excluded.fetched_at, last_good_at=excluded.last_good_at, updated_at=excluded.updated_at,
        alerted=excluded.alerted
    `).run(tenant, a.provider, a.account, source, a.plan ?? (a.error ? ex?.plan : undefined) ?? null, a.host ?? null,
      a.error ?? null, a.error ? ex?.windows ?? '[]' : JSON.stringify(a.windows), a.fetchedAt,
      a.error ? ex?.last_good_at ?? null : a.fetchedAt, new Date(nowMs).toISOString(), JSON.stringify(Object.fromEntries(alerted)));
    for (const entry of entries) writeActivity(entry);
    db.exec('COMMIT');
    return entries.length;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function listLimits(db: DatabaseSync, tenant: string, nowMs = Date.now()): PlanLimitsAccount[] {
  // SAFETY: plan_limits defines these column types in initIngestSchema; writes go through upsertLimits.
  const rows = db.prepare('SELECT * FROM plan_limits WHERE tenant_id=? ORDER BY provider, account').all(tenant) as unknown as LimitsRow[];
  return rows.map(r => ({
    provider: r.provider, account: r.account, source: r.source, plan: r.plan ?? undefined, host: r.host ?? undefined,
    error: r.error ?? undefined, windows: json(r.windows, []), fetchedAt: r.fetched_at, lastGoodAt: r.last_good_at ?? undefined,
    stale: Boolean(r.error) || nowMs - Date.parse(r.fetched_at) > LIMITS_STALE_AFTER_MS,
  }));
}

export function listIngestAgents(db: DatabaseSync, tenant: string, source: string): AgentRow[] {
  // SAFETY: the declared ingest_agents schema uses only TEXT and INTEGER columns.
  const rows = db.prepare(`SELECT * FROM ingest_agents WHERE tenant_id=? AND source=? ORDER BY name`).all(tenant, source) as unknown as Array<Record<string, string | number | null>>;
  return rows.map(r => ({
    id: `${source}:${r.external_id}`, source, team: (r.team as string) || source, name: r.name as string, role: (r.role as string) ?? undefined,
    rawStatus: r.status as string, task: (r.task as string) ?? undefined, lastSignal: r.last_signal as string, href: (r.href as string) ?? undefined,
    tag: (r.tag as string) ?? undefined, color: (r.color as AgentRow['color']) ?? undefined,
  }));
}

/** Who a task can be assigned to: every connected key, plus each agent that has reported. IDs match the roster's agent keys. */
export function listAssignees(db: DatabaseSync, config: { tenant: string; connectors: { id: string; name?: unknown }[] }) {
  return config.connectors.flatMap(c => [
    { id: c.id, name: typeof c.name === 'string' ? c.name : c.id, source: c.id },
    ...listIngestAgents(db, config.tenant, c.id).map(a => ({ id: a.id.slice(c.id.length + 1), name: a.name, source: c.id })),
  ]);
}
