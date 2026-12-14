// SQLite-backed detailed task/activity log, plus a lightweight agent status
// history table for the v2 sparkline.
//
// Uses Node's built-in node:sqlite (available Node 22.5+, no extra dependency,
// no native-module cross-compile headaches across dev/prod hosts).
//
// Why SQLite here and not Redis: Redis's audit:log stream was wired up but
// never actually written to (confirmed empty in production). Redis stays the
// source of truth for live/ephemeral agent state (agent:*:state, alerts,
// task queues) — this file is specifically for durable, queryable activity
// history with more detail (agent, action, detail, model, status, timestamp)
// modeled after the SQLite agent-log pattern
// from the komputermechanic.com tutorial.
//
// v2 additions over v1:
//   - task_log.consequential — a live server had been running with this
//     concept already (its /api/activity responses included a
//     "consequential" flag that never existed in v1's schema or route code),
//     so this formalizes something that was apparently already in informal
//     use rather than inventing a new field.
//   - agent_status_snapshots — backs the v2 status-history sparkline. There
//     is no external source for "what was this agent's status N hours ago,"
//     so this table is populated by sampling on every /api/agents poll (see
//     recordStatusSnapshot in app/api/agents/route.ts). History only goes as
//     far back as this dashboard has been running and polling — it is not
//     retroactive, and the UI should say so.
//   - task_log richness columns (2026-09-06, ported from v1's 2026-09-01
//     migration) — resource_type/resource_id/reasoning/before_value/
//     after_value. Every agent's AGENTS.md already instructs it to send
//     these via redis-agent.sh's --resource/--reasoning/etc flags; v2 was
//     accepting and silently dropping them until this migration.

import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { initIngestSchema } from './ingest-store.ts';

export const DATA_DIR = process.env.SQLITE_DATA_DIR || path.join(process.cwd(), 'data');
// Default file is gremlyte.db; an install that predates the rename keeps using its mission-control.db.
const DB_PATH = process.env.SQLITE_PATH || (() => {
  const next = path.join(DATA_DIR, 'gremlyte.db');
  const old = path.join(DATA_DIR, 'mission-control.db');
  return !fs.existsSync(next) && fs.existsSync(old) ? old : next;
})();
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAX_BACKUPS = 5;
// Backups made before the rename are mission-control-*.db; keep listing and pruning them. Sort by the timestamp part.
const BACKUP_FILE = /^(?:gremlyte|mission-control)-(\d.*)\.db$/;
const backupFiles = () => fs.readdirSync(BACKUP_DIR).filter(f => BACKUP_FILE.test(f)).sort((a, b) => a.replace(BACKUP_FILE, '$1').localeCompare(b.replace(BACKUP_FILE, '$1')));

const globalForDb = globalThis as typeof globalThis & { gremlyteDb?: DatabaseSync };

// Note: DB creation is intentionally lazy (see getDb() below), not run as a
// module-level side effect. Next.js's build-time "Collecting page data" step
// imports route modules for static analysis; a top-level `createDb()` call
// there would open/lock the SQLite file during `next build` even when no
// request is being served, which collides with any already-running server
// process holding the same file (observed as "database is locked" build
// failures).

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

// SQLite has no "ADD COLUMN IF NOT EXISTS", so read the existing shape first.
// Idempotent: safe to run on every process start, on a fresh DB, and on the
// live production DB that already has data in it.
const ADDITIVE_TASK_LOG_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: 'resource_type', ddl: 'TEXT' },
  { name: 'resource_id',   ddl: 'TEXT' },
  { name: 'reasoning',     ddl: 'TEXT' },
  { name: 'before_value',  ddl: 'TEXT' },
  { name: 'after_value',   ddl: 'TEXT' },
];

// Connector architecture (docs/connectors.md): every record carries a tenant and the connector
// instance it came from. Both are additive; existing rows read as tenant 'self', source NULL.
const TENANT_SOURCE_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: 'tenant_id', ddl: "TEXT DEFAULT 'self'" },
  { name: 'source',    ddl: 'TEXT' },
];

function addMissingColumns(database: DatabaseSync, table: string, cols: Array<{ name: string; ddl: string }>) {
  const existing = new Set(
    database.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
  );
  for (const col of cols) {
    if (existing.has(col.name)) continue;
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${col.name} ${col.ddl};`);
  }
}

function migrateAdditiveColumns(database: DatabaseSync) {
  addMissingColumns(database, 'task_log', [...ADDITIVE_TASK_LOG_COLUMNS, ...TENANT_SOURCE_COLUMNS, { name: 'external_id', ddl: 'TEXT' }]);
  addMissingColumns(database, 'agent_status_snapshots', TENANT_SOURCE_COLUMNS);
}

function initSchema(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS connectors (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      config_json TEXT NOT NULL,
      secrets_enc TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS infra_checks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS infra_checks_name ON infra_checks(name COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','member','viewer')),
      disabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TRIGGER IF NOT EXISTS revoke_user_sessions
      AFTER UPDATE OF disabled, password_hash ON users
      WHEN NEW.disabled = 1 OR NEW.password_hash != OLD.password_hash
      BEGIN DELETE FROM sessions WHERE user_id = NEW.id; END;

    CREATE TABLE IF NOT EXISTS task_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      agent         TEXT NOT NULL,
      action        TEXT,
      detail        TEXT,
      model         TEXT,
      status        TEXT DEFAULT 'completed',
      consequential INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_log_agent ON task_log(agent);
    CREATE INDEX IF NOT EXISTS idx_task_log_created ON task_log(created_at);

    CREATE TABLE IF NOT EXISTS agent_status_snapshots (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      agent      TEXT NOT NULL,
      status     TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_agent_created ON agent_status_snapshots(agent, created_at);
  `);
  migrateAdditiveColumns(database);
  database.exec(
    `CREATE INDEX IF NOT EXISTS idx_task_log_consequential
       ON task_log(consequential, created_at) WHERE consequential = 1;`
  );
  // Idempotent ingest of activity events (docs/connectors.md section 2): unique per (tenant, source, external_id).
  database.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_task_log_external
       ON task_log(tenant_id, source, external_id) WHERE external_id IS NOT NULL;`
  );
  initIngestSchema(database);
  const hash = process.env.DASH_ADMIN_PASSWORD_HASH?.trim();
  if (hash) {
    const now = new Date().toISOString();
    if (database.prepare(`INSERT INTO users (id, username, password_hash, role, created_at, updated_at)
        SELECT ?, 'admin', ?, 'admin', ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)`)
      .run(randomUUID(), hash, now, now).changes) console.info('[gremlyte] Migrated the legacy admin login to user admin.');
  }
}

// Snapshot the DB file, then prune to the last MAX_BACKUPS. Cheap insurance
// against a bad migration, a corrupted write, or an agent wiping rows it
// shouldn't have — mirrors the "always keep backups, keep last 5" rule from
// the tutorial, applied to our actual persistence layer instead of a single
// index.html file. Callable on process start AND on-demand (see
// app/api/db/backup/route.ts, wired to a daily cron job).
export function backupAndPrune(): { created: string | null; kept: string[] } {
  try {
    ensureDirs();
    if (!fs.existsSync(DB_PATH)) return { created: null, kept: [] }; // nothing to back up yet
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(BACKUP_DIR, `gremlyte-${stamp}.db`);
    fs.copyFileSync(DB_PATH, dest);

    const files = backupFiles();
    const excess = files.length - MAX_BACKUPS;
    for (let i = 0; i < excess; i++) {
      fs.unlinkSync(path.join(BACKUP_DIR, files[i]));
    }
    const kept = backupFiles();
    return { created: dest, kept };
  } catch (e) {
    // Backup failure shouldn't take down the app; just log it.
    console.error('[db] backup failed:', e);
    return { created: null, kept: [] };
  }
}

export function listBackups(): string[] {
  try {
    ensureDirs();
    return backupFiles().reverse();
  } catch {
    return [];
  }
}

function createDb(): DatabaseSync {
  ensureDirs();
  backupAndPrune();
  const database = new DatabaseSync(DB_PATH);
  database.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  initSchema(database);
  return database;
}

// Lazy singleton: the DB file is only opened on first real use (a request
// handler calling insertLogEntry/listLogEntries/clearLogEntries), never as a
// module-load side effect. This avoids `next build`'s page-data collection
// step opening/locking the file while a dev/prod server may already hold it.
//
export function getDb(): DatabaseSync {
  if (!globalForDb.gremlyteDb) {
    globalForDb.gremlyteDb = createDb();
  }
  return globalForDb.gremlyteDb;
}

export interface TaskLogEntry {
  id: number;
  agent: string;
  action: string | null;
  detail: string | null;
  model: string | null;
  status: string | null;
  consequential: number;
  created_at: string;
  resource_type: string | null;
  resource_id: string | null;
  reasoning: string | null;
  before_value: string | null;
  after_value: string | null;
}

export function insertLogEntry(entry: {
  agent: string;
  action?: string;
  detail?: string;
  model?: string;
  status?: string;
  consequential?: boolean;
  created_at?: string;
  resource_type?: string;
  resource_id?: string;
  reasoning?: string;
  before_value?: string;
  after_value?: string;
  source?: string;
  tenant_id?: string;
  external_id?: string;
}): TaskLogEntry {
  const database = getDb();
  const created_at = entry.created_at || new Date().toISOString();
  // A repeated external_id from the same source is a no-op (idempotent re-post).
  const stmt = database.prepare(
    `INSERT OR IGNORE INTO task_log
       (agent, action, detail, model, status, consequential, created_at,
        resource_type, resource_id, reasoning, before_value, after_value, source, tenant_id, external_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const result = stmt.run(
    entry.agent,
    entry.action ?? null,
    entry.detail ?? null,
    entry.model ?? null,
    entry.status ?? 'completed',
    entry.consequential ? 1 : 0,
    created_at,
    entry.resource_type ?? null,
    entry.resource_id ?? null,
    entry.reasoning ?? null,
    entry.before_value ?? null,
    entry.after_value ?? null,
    entry.source ?? null,
    entry.tenant_id ?? 'self',
    entry.external_id ?? null
  );
  let id = Number(result.lastInsertRowid);
  if (Number(result.changes) === 0) {
    id = Number((database.prepare(`SELECT id FROM task_log WHERE tenant_id = ? AND source IS ? AND external_id = ?`)
      .get(entry.tenant_id ?? 'self', entry.source ?? null, entry.external_id ?? null) as { id: number }).id);
  }
  return {
    id,
    agent: entry.agent,
    action: entry.action ?? null,
    detail: entry.detail ?? null,
    model: entry.model ?? null,
    status: entry.status ?? 'completed',
    consequential: entry.consequential ? 1 : 0,
    created_at,
    resource_type: entry.resource_type ?? null,
    resource_id: entry.resource_id ?? null,
    reasoning: entry.reasoning ?? null,
    before_value: entry.before_value ?? null,
    after_value: entry.after_value ?? null,
  };
}

export function listLogEntries(limit = 200, tenant = 'self'): TaskLogEntry[] {
  const database = getDb();
  const stmt = database.prepare(`SELECT * FROM task_log WHERE tenant_id = ? ORDER BY id DESC LIMIT ?`);
  // SAFETY: initSchema defines and migrates task_log to these column types before any query.
  return stmt.all(tenant, limit) as unknown as TaskLogEntry[];
}

// --- Agent status history (sparkline) ---------------------------------

// Sampled on every /api/agents poll rather than on a fixed timer, so it needs
// no background process of its own — but that also means the resolution is
// only as good as how often the dashboard is being polled, and there is a
// gap in history for any period nobody had the dashboard open.
export function recordStatusSnapshot(agent: string, status: string, source?: string): void {
  const database = getDb();
  // Skip if the last recorded status for this agent hasn't changed and is
  // recent — no point in a snapshot row every 5s of unbroken "idle".
  const last = database
    .prepare(`SELECT status, created_at FROM agent_status_snapshots WHERE agent = ? ORDER BY id DESC LIMIT 1`)
    .get(agent) as { status: string; created_at: string } | undefined;
  const now = new Date();
  if (last && last.status === status) {
    const ageMs = now.getTime() - new Date(last.created_at).getTime();
    if (ageMs < 5 * 60 * 1000) return; // same status seen in the last 5 minutes, don't duplicate
  }
  database
    .prepare(`INSERT INTO agent_status_snapshots (agent, status, created_at, source) VALUES (?, ?, ?, ?)`)
    .run(agent, status, now.toISOString(), source ?? null);
  pruneSnapshots(now.getTime());
}

// Keep 7 days of snapshots (history views read at most 24h). Runs at most hourly.
let lastPrune = 0;
function pruneSnapshots(nowMs: number): void {
  if (nowMs - lastPrune < 60 * 60 * 1000) return;
  lastPrune = nowMs;
  getDb()
    .prepare(`DELETE FROM agent_status_snapshots WHERE created_at < ?`)
    .run(new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString());
}

export interface StatusSnapshot {
  status: string;
  created_at: string;
}

export function getStatusHistory(agent: string, sinceHours = 24): StatusSnapshot[] {
  const database = getDb();
  const since = new Date(Date.now() - sinceHours * 60 * 60 * 1000).toISOString();
  // SAFETY: the query selects the two NOT NULL TEXT columns of agent_status_snapshots.
  return database
    .prepare(`SELECT status, created_at FROM agent_status_snapshots WHERE agent = ? AND created_at >= ? ORDER BY created_at ASC`)
    .all(agent, since) as unknown as StatusSnapshot[];
}
