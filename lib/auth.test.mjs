// Run: npm test   (node --test, Node >= 22.18 strips TS types natively)
import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { hashPassword, verifyPassword, decide, clientIp, loginBlocked, recordLoginFailure, resetLoginLimits, clearLoginFailures, kdfBusy, acquireKdfSlot } from './auth.ts';

const member = { userId: 'member', role: 'member' };

test('password hash verify', async () => {
  const h = await hashPassword('correct horse');
  assert.ok(await verifyPassword('correct horse', h));
  assert.ok(!(await verifyPassword('wrong', h)));
  assert.ok(!(await verifyPassword('x', 'not-a-hash')));
});

test('decide: auth, bearer, csrf, host', () => {
  const cfg = { ingestToken: 'ingest', allowedHosts: ['dash.example.com'] };
  const base = { method: 'GET', pathname: '/', host: 'dash.example.com', origin: null, setupMode: false, session: null, authorization: null };
  assert.equal(decide(base, cfg), 'login');
  assert.equal(decide({ ...base, pathname: '/api/agents' }, cfg), 'unauthorized');
  assert.equal(decide({ ...base, pathname: '/login' }, cfg), 'allow');
  assert.equal(decide({ ...base, pathname: '/api/auth/logout' }, cfg), 'unauthorized');
  assert.equal(decide({ ...base, session: member }, cfg), 'allow');
  assert.equal(decide({ ...base, host: 'evil.com', session: member }, cfg), 'forbidden');
  const post = { ...base, method: 'POST', pathname: '/api/tasks', session: member };
  assert.equal(decide({ ...post, origin: 'https://dash.example.com' }, cfg), 'allow');
  assert.equal(decide({ ...post, origin: 'https://evil.com' }, cfg), 'forbidden');
  assert.equal(decide({ ...post, origin: 'null' }, cfg), 'forbidden');
  assert.equal(decide({ ...post, origin: null }, cfg), 'allow');
  assert.equal(decide({ ...post, session: null, authorization: 'Bearer ingest' }, cfg), 'unauthorized');
  for (const token of ['ingest', 'unknown']) {
    assert.equal(decide({ ...post, pathname: '/api/unknown', session: null, authorization: `Bearer ${token}` }, cfg), 'unauthorized');
  }
});

test('setup mode, role matrix and service token scope', () => {
  const cfg = { ingestToken: 'ingest', isConnectorToken: token => token === 'specific' };
  const base = { host: 'h', origin: null, authorization: null, session: null };
  const req = (method, pathname, extra) => decide({ ...base, method, pathname, setupMode: false, ...extra }, cfg);
  for (const pathname of ['/setup', '/api/setup', '/api/health']) {
    assert.equal(req('GET', pathname, { setupMode: true }), 'allow');
    if (pathname !== '/api/health') assert.equal(req('GET', pathname), 'not-found');
  }
  assert.equal(req('POST', '/api/setup', { setupMode: true, origin: 'null' }), 'forbidden');
  assert.equal(req('GET', '/login', { setupMode: true }), 'setup');
  assert.equal(req('POST', '/api/ingest/agents', { setupMode: true, authorization: 'Bearer ingest' }), 'setup-required');
  for (const role of ['admin', 'member', 'viewer']) {
    const extra = { session: { userId: role, role } };
    assert.equal(req('GET', '/settings', extra), role === 'admin' ? 'allow' : 'home');
    assert.equal(req('GET', '/api/admin/users', extra), role === 'admin' ? 'allow' : 'forbidden');
    assert.equal(req('GET', '/api/infra', extra), 'allow');
    assert.equal(req('POST', '/api/tasks', extra), role === 'viewer' ? 'forbidden' : 'allow');
    assert.equal(req('POST', '/api/approvals/x/decide', extra), role === 'viewer' ? 'forbidden' : 'allow');
    assert.equal(req('POST', '/api/auth/logout', extra), 'allow');
    assert.equal(req('POST', '/api/account/password', extra), 'allow');
    assert.equal(req('POST', '/api/ingest/agents', extra), 'unauthorized');
  }
  for (const p of ['/api/ingest/agents', '/api/activity', '/api/agents', '/api/alerts']) {
    assert.equal(req('POST', p, { authorization: 'Bearer ingest' }), 'allow', p);
    assert.equal(req('GET', p, { authorization: 'Bearer ingest' }), 'unauthorized', p);
  }
  assert.equal(req('POST', '/api/ingest/agents', { authorization: 'Bearer specific' }), 'allow');
  for (const token of ['ingest', 'specific'])
    assert.equal(req('POST', '/api/admin/users', { authorization: 'Bearer ' + token }), 'unauthorized');
});

test('old N=16384 hashes still verify; new hashes use N=2^17', async () => {
  const salt = Buffer.from('0123456789abcdef');
  const old = `scrypt$16384$8$1$${salt.toString('base64url')}$${scryptSync('pw', salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64url')}`;
  assert.ok(await verifyPassword('pw', old));
  assert.ok(!(await verifyPassword('no', old)));
  const r1 = await acquireKdfSlot(0), r2 = await acquireKdfSlot(0);
  assert.ok(r1 && r2 && kdfBusy(), 'two slots taken = busy');
  assert.equal(await acquireKdfSlot(0), null, 'no wait = rejected while busy');
  const waiters = [acquireKdfSlot(5000), acquireKdfSlot(5000)];
  r1(); r1(); // double release is a no-op
  const got = await Promise.race(waiters);
  assert.ok(got && kdfBusy(), 'one waiter takes the freed slot, cap holds');
  got(); r2();
  for (const w of waiters) { const x = await w; if (x && x !== got) x(); }
  assert.ok(!kdfBusy());
  assert.ok((await hashPassword('pw')).startsWith('scrypt$131072$8$1$'));
});

test('rate limit: XFF ignored unless trusted proxy; global cap', () => {
  const r = xff => new Request('http://x', { headers: { 'x-forwarded-for': xff } });
  assert.equal(clientIp(r('1.2.3.4'), {}), 'direct');
  assert.equal(clientIp(r('9.9.9.9, 1.2.3.4'), { DASH_TRUSTED_PROXY: '1' }), '1.2.3.4');
  assert.equal(clientIp(r('spoof, 198.51.100.5, 172.16.0.1'), { DASH_TRUSTED_PROXY: '2' }), '198.51.100.5');

  // fail closed: bad setting, too few hops, non-IP value
  for (const v of ['0', 'false', 'abc', '-1', '1x']) assert.equal(clientIp(r('1.2.3.4'), { DASH_TRUSTED_PROXY: v }), 'direct');
  assert.equal(clientIp(r('1.2.3.4'), { DASH_TRUSTED_PROXY: '2' }), 'direct');
  assert.equal(clientIp(r('not-an-ip'), { DASH_TRUSTED_PROXY: '1' }), 'direct');
  resetLoginLimits();
  // shared 'direct' bucket: no 5-fail lockout, only the global cap
  for (let i = 0; i < 10; i++) recordLoginFailure('direct');
  assert.ok(!loginBlocked('direct'));
  resetLoginLimits();
  for (let i = 0; i < 49; i++) recordLoginFailure(`ip${i}`);
  assert.ok(!loginBlocked('fresh'));
  recordLoginFailure('ip49');
  assert.ok(loginBlocked('fresh'), 'global cap blocks every IP');
  clearLoginFailures('ip49', Date.now() + 16 * 60 * 1000); // outside the window: no refund
  assert.ok(loginBlocked('fresh'));
  clearLoginFailures('ip49'); // a success refunds its pre-counted attempt
  assert.ok(!loginBlocked('fresh'));
  resetLoginLimits();
});
