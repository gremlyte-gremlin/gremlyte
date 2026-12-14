import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { safeEqual, SESSION_TTL_SEC, type Role } from './auth.ts';
import { getDb } from './db.ts';

export type User = { id: string; username: string; role: Role };
export type ListedUser = User & { disabled: number; created_at: string };
type Credentials = User & { password_hash: string };

export const validUsername = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{2,32}$/.test(value);
export const validPassword = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 12 && value.length <= 1024;

const nowSec = () => Math.floor(Date.now() / 1000);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const validSession = (value: string | undefined): value is string => !!value && /^[\w-]{43}$/.test(value);

export function listUsers(): ListedUser[] {
  const rows = getDb().prepare('SELECT id, username, role, disabled, created_at FROM users ORDER BY username').all() as ListedUser[];
  return rows.map(row => ({ ...row })); // SQLite returns null-prototype rows; React needs plain objects.
}

export function credentials(username: string): Credentials | undefined {
  return getDb().prepare('SELECT id, username, role, password_hash FROM users WHERE username = ? AND disabled = 0')
    .get(username) as Credentials | undefined;
}

export function createUser(username: string, role: Role, hash: string): string | null {
  const id = randomUUID(), now = new Date().toISOString();
  return getDb().prepare('INSERT INTO users (id, username, role, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING')
    .run(id, username, role, hash, now, now).changes ? id : null;
}

export function lookupSession(cookie?: string, now = nowSec()): User | null {
  if (!validSession(cookie)) return null;
  return getDb().prepare(`SELECT users.id, username, role FROM sessions JOIN users ON user_id = users.id
    WHERE id_hash = ? AND expires_at > ? AND disabled = 0`).get(digest(cookie), now) as User | undefined ?? null;
}

export function createSession(userId: string, expectedHash: string, now = nowSec()): string | null {
  const db = getDb(), cookie = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  return db.prepare(`INSERT INTO sessions (id_hash, user_id, created_at, expires_at)
    SELECT ?, id, ?, ? FROM users WHERE id = ? AND disabled = 0 AND password_hash = ?`)
    .run(digest(cookie), now, now + SESSION_TTL_SEC, userId, expectedHash).changes ? cookie : null;
}

export function revokeSession(cookie?: string): void {
  if (validSession(cookie)) getDb().prepare('DELETE FROM sessions WHERE id_hash = ?').run(digest(cookie));
}

type Change = { role?: Role; disabled?: boolean; hash?: string } | 'delete';
export type ChangeResult = 'ok' | 'not-found' | 'last-admin' | 'self' | 'forbidden';

export function changeUser(actorId: string, id: string, change: Change): ChangeResult {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const run = (): ChangeResult => {
      if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'admin' AND disabled = 0").get(actorId)) return 'forbidden';
      const target = db.prepare('SELECT role, disabled FROM users WHERE id = ?').get(id);
      if (!target) return 'not-found';
      if (change === 'delete' && actorId === id) return 'self';
      if (target.role === 'admin' && !target.disabled &&
          (change === 'delete' || change.disabled || (change.role && change.role !== 'admin')) &&
          !db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?").get(id)) return 'last-admin';
      if (change === 'delete') db.prepare('DELETE FROM users WHERE id = ?').run(id);
      else {
        db.prepare(`UPDATE users SET role = COALESCE(?, role), disabled = COALESCE(?, disabled),
          password_hash = COALESCE(?, password_hash), updated_at = ? WHERE id = ?`)
          .run(change.role ?? null, change.disabled === undefined ? null : Number(change.disabled), change.hash ?? null, new Date().toISOString(), id);
      }
      return 'ok';
    };
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function changeOwnPassword(id: string, expectedHash: string, hash: string): boolean {
  return Boolean(getDb().prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND disabled = 0 AND password_hash = ?')
    .run(hash, new Date().toISOString(), id, expectedHash).changes);
}

const setup = globalThis as typeof globalThis & { gremlyteSetupCode?: string };
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function setupRequired(): boolean {
  if (getDb().prepare("SELECT 1 FROM users WHERE role = 'admin' AND disabled = 0").get()) {
    delete setup.gremlyteSetupCode;
    return false;
  }
  if (!setup.gremlyteSetupCode) {
    const group = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    setup.gremlyteSetupCode = group() + '-' + group();
    console.info('[gremlyte] First-run setup: open /setup and enter code %s', setup.gremlyteSetupCode);
  }
  return true;
}

export function matchSetupCode(code: string): boolean {
  return setupRequired() && !!setup.gremlyteSetupCode && safeEqual(code.trim().toUpperCase(), setup.gremlyteSetupCode);
}

export function completeSetup(code: string, username: string, hash: string): string | null {
  if (!matchSetupCode(code)) return null;
  const id = randomUUID(), now = new Date().toISOString();
  const inserted = getDb().prepare(`INSERT INTO users (id, username, password_hash, role, created_at, updated_at)
    SELECT ?, ?, ?, 'admin', ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND disabled = 0)
    ON CONFLICT(username) DO NOTHING`).run(id, username, hash, now, now);
  if (!inserted.changes) return null;
  delete setup.gremlyteSetupCode;
  return createSession(id, hash);
}
