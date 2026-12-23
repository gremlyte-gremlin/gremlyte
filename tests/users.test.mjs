import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const directory = mkdtempSync(join(tmpdir(), 'gremlyte-users-'));
process.env.SQLITE_DATA_DIR = directory;
delete process.env.SQLITE_PATH;
delete process.env.DASH_ADMIN_PASSWORD_HASH;
const { getDb } = await import('../lib/db.ts');
const { setupRequired, completeSetup, createUser, changeUser, createSession,
  revokeSession, lookupSession, credentials, changeOwnPassword, listUsers } = await import('../lib/users.ts');
after(() => { getDb().close(); rmSync(directory, { recursive: true, force: true }); });

test('the first account is an admin and closes setup', () => {
  assert.equal(setupRequired(), true);
  const cookie = completeSetup('Admin', 'hash');
  assert.equal(lookupSession(cookie).role, 'admin');
  assert.equal(setupRequired(), false);
  assert.equal(completeSetup('second', 'hash'), null);
  assert.equal(listUsers().length, 1);
  assert.equal(Object.getPrototypeOf(listUsers()[0]), Object.prototype);
});

test('role changes, last-admin guard and sessions (digest, expiry, logout, disable, reset, delete)', () => {
  const admin = credentials('admin').id;
  assert.equal(createUser('ADMIN', 'viewer', 'hash'), null);
  assert.equal(changeUser(admin, admin, 'delete'), 'self');
  assert.equal(changeUser(admin, admin, { disabled: true }), 'last-admin');
  assert.equal(changeUser(admin, admin, { role: 'member' }), 'last-admin');
  const id = createUser('new-user', 'member', 'hash');
  const cookie = createSession(id, 'hash', 10);
  assert.match(cookie, /^[\w-]{43}$/);
  assert.equal(getDb().prepare('SELECT id_hash FROM sessions WHERE user_id = ?').get(id).id_hash,
    createHash('sha256').update(cookie).digest('hex'));
  assert.equal(lookupSession(cookie, 10).role, 'member');
  assert.equal(lookupSession(cookie, 10 + 43200), null);
  assert.equal(changeUser(admin, id, { role: 'viewer' }), 'ok');
  assert.equal(lookupSession(cookie, 10).role, 'viewer');
  revokeSession(cookie);
  assert.equal(lookupSession(cookie, 10), null);
  const active = createSession(id, 'hash');
  assert.equal(changeUser(admin, id, { disabled: true }), 'ok');
  assert.equal(changeUser(admin, id, { disabled: false }), 'ok');
  assert.equal(lookupSession(active), null);
  const renewed = createSession(id, 'hash');
  assert.equal(changeOwnPassword(id, 'wrong', 'new'), false);
  assert.equal(changeOwnPassword(id, 'hash', 'new'), true);
  assert.equal(lookupSession(renewed), null);
  assert.equal(createSession(id, 'hash'), null);
  assert.ok(createSession(id, 'new'));
  assert.equal(changeUser(admin, id, 'delete'), 'ok');
  assert.equal(getDb().prepare('SELECT 1 FROM sessions WHERE user_id = ?').get(id), undefined);
});
