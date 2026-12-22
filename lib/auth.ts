// Built-in auth primitives. Pure node:crypto, no imports from the app, so the
// proxy (proxy.ts), route handlers, scripts/hash-password.mjs and the tests all
// share one implementation. Keep it dependency-free.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { ROLES, type Role } from './roles.ts';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export const SESSION_COOKIE = 'dash_session';
export const SESSION_TTL_SEC = 12 * 60 * 60;

// ---- constant-time compare ------------------------------------------------

/** Constant-time string equality (hashes first so length differences don't leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

// ---- password hashing -----------------------------------------------------
// Format: scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>

// Params are read from the stored hash on verify, so older (N=16384) hashes keep working.
const SCRYPT = { N: 131072, r: 8, p: 1, keylen: 32, maxmem: 256 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { N, r, p, keylen, maxmem } = SCRYPT;
  const hash = await scryptAsync(password, salt, keylen, { N, r, p, maxmem });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

// Async so a login burst can't block the event loop (N=2^17 is ~100ms+ of CPU each).
// Each N=2^17 hash takes ~128 MB, so cap concurrent ones. The slot is taken synchronously with the
// check, so waiters can't overshoot the cap; waiters are capped too. Caller must release().
let kdfInFlight = 0, kdfWaiters = 0;
const MAX_KDF_IN_FLIGHT = 2, MAX_KDF_WAITERS = 8;
export function kdfBusy(): boolean { return kdfInFlight >= MAX_KDF_IN_FLIGHT; }

export async function acquireKdfSlot(ms = 250): Promise<(() => void) | null> {
  const take = () => { kdfInFlight++; let done = false; return () => { if (!done) { done = true; kdfInFlight--; } }; };
  if (!kdfBusy()) return take();
  if (kdfWaiters >= MAX_KDF_WAITERS) return null;
  kdfWaiters++;
  try {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await new Promise(r => setTimeout(r, 25));
      if (!kdfBusy()) return take(); // check + take in the same tick
    }
    return null;
  } finally { kdfWaiters--; }
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  return verifyPasswordInner(password, stored);
}

async function verifyPasswordInner(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  try {
    const expected = Buffer.from(hash, 'base64url');
    const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false; // malformed params
  }
}

export { ROLES, type Role } from './roles.ts';
export const validRole = (v: unknown): v is Role => ROLES.some(role => role === v);

// ---- request decision (pure; used by proxy.ts) ----------------------------

export interface AuthConfig {
  ingestToken?: string;
  /** True for a per-connector ingest token (config). Such tokens only open the ingest endpoints. */
  isConnectorToken?: (token: string) => boolean;
  allowedHosts?: string[]; // empty/undefined = no host restriction
}

export interface AuthInput {
  method: string;
  pathname: string;
  host: string | null;
  origin: string | null;
  session: { userId: string; role: Role } | null;
  setupMode: boolean;
  authorization: string | null;
}

export type AuthDecision = 'allow' | 'login' | 'unauthorized' | 'forbidden' | 'setup' | 'setup-required' | 'not-found' | 'home';

const PUBLIC = (p: string) => p === '/login' || p === '/api/health' || p === '/api/auth/login';

const INGEST_PATH = '/api/ingest/';

// DASH_INGEST_TOKEN also opens these legacy POST routes.
const INGEST_TOKEN_PATHS = ['/api/activity'];
export const approvalCheckPath = (pathname: string) => /^\/api\/ingest\/approvals\/[^/]+$/.test(pathname);
export function ingestTokenAllowed(method: string, pathname: string): boolean {
  return method === 'GET' ? approvalCheckPath(pathname) || pathname === '/api/ingest/tasks'
    : method === 'POST' && (pathname.startsWith(INGEST_PATH) || INGEST_TOKEN_PATHS.includes(pathname));
}

function bearerOk(input: AuthInput, cfg: AuthConfig): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(input.authorization ?? '');
  if (!m) return false;
  const token = m[1].trim();
  return !!cfg.ingestToken && safeEqual(token, cfg.ingestToken) && ingestTokenAllowed(input.method, input.pathname);
}

export function hostAllowed(host: string | null, allowedHosts?: string[]): boolean {
  if (!allowedHosts?.length) return true;
  const name = (host ?? '').toLowerCase();
  return allowedHosts.includes(name) || allowedHosts.includes(name.replace(/:\d+$/, ''));
}

export function decide(input: AuthInput, cfg: AuthConfig): AuthDecision {
  const mcp = input.pathname === '/mcp';
  const isApi = mcp || input.pathname.startsWith('/api/');
  const deny: AuthDecision = isApi ? 'unauthorized' : 'login';

  // DNS-rebinding defense.
  if (!hostAllowed(input.host, cfg.allowedHosts)) return 'forbidden';

  const setupPath = input.pathname === '/setup' || input.pathname === '/api/setup';
  if (input.setupMode && !setupPath && input.pathname !== '/api/health') return isApi ? 'setup-required' : 'setup';
  if (!input.setupMode && setupPath) return 'not-found';

  if (mcp) {
    const token = /^Bearer\s+(.+)$/i.exec(input.authorization ?? '')?.[1].trim();
    return token && cfg.isConnectorToken?.(token) ? 'allow' : 'unauthorized';
  }

  // Valid bearer token: machine caller, no cookie => no CSRF concern.
  if (!input.setupMode && isApi && bearerOk(input, cfg)) return 'allow';

  // Ingest routes take connector tokens only: a session cookie can never ingest, and a connector
  // token opens nothing else (it falls through to the session check everywhere else).
  if (input.pathname.startsWith(INGEST_PATH)) {
    const token = /^Bearer\s+(.+)$/i.exec(input.authorization ?? '')?.[1].trim();
    return ingestTokenAllowed(input.method, input.pathname) && token && cfg.isConnectorToken?.(token) ? 'allow' : deny;
  }

  // CSRF: any state-changing request without a bearer token must be same-origin.
  const safeMethod = input.method === 'GET' || input.method === 'HEAD' || input.method === 'OPTIONS';
  if (!safeMethod && input.origin) {
    let originHost: string | null = null;
    try { originHost = new URL(input.origin).host.toLowerCase(); } catch { /* "null" etc. */ }
    if (originHost !== (input.host ?? '').toLowerCase()) return 'forbidden';
  }

  if (setupPath || PUBLIC(input.pathname)) return 'allow';
  if (!input.session) return deny;
  const adminPath = input.pathname.startsWith('/settings') || input.pathname === '/setup/sources'
    || input.pathname === '/api/admin' || input.pathname.startsWith('/api/admin/');
  if (adminPath && input.session.role !== 'admin') return isApi ? 'forbidden' : 'home';
  if (input.session.role === 'viewer' && !safeMethod &&
      !(input.method === 'POST' && ['/api/auth/logout', '/api/account/password'].includes(input.pathname))) return 'forbidden';
  return 'allow';
}

// ---- login rate limit (in-memory, per IP) ---------------------------------
// ponytail: per-process memory; resets on restart and isn't shared across replicas.

const attempts = new Map<string, { count: number; reset: number }>();
const MAX_FAILS = 5;
const MAX_GLOBAL_FAILS = 50; // across all IPs, so rotating IPs can't brute-force
const WINDOW_MS = 15 * 60 * 1000;
let global = { count: 0, reset: 0 };

/** Test helper: forget all rate-limit state. */
export function resetLoginLimits(): void { attempts.clear(); global = { count: 0, reset: 0 }; }

export function loginBlocked(ip: string, now = Date.now()): boolean {
  if (global.reset > now && global.count >= MAX_GLOBAL_FAILS) return true;
  // 'direct' = no trustworthy client identity: a 5-fail per-IP lock there would let anyone lock
  // everyone out, so only the global cap applies. Set DASH_TRUSTED_PROXY for real per-IP limits.
  if (ip === 'direct') return false;
  const a = attempts.get(ip);
  return !!a && a.reset > now && a.count >= MAX_FAILS;
}

/** Call BEFORE the KDF so concurrent bursts are counted; clearLoginFailures on success. */
export function recordLoginFailure(ip: string, now = Date.now()): void {
  if (global.reset > now) global.count++;
  else global = { count: 1, reset: now + WINDOW_MS };
  if (attempts.size > 1000) for (const [k, v] of attempts) if (v.reset <= now) attempts.delete(k);
  const a = attempts.get(ip);
  if (a && a.reset > now) a.count++;
  else attempts.set(ip, { count: 1, reset: now + WINDOW_MS });
}

export function clearLoginFailures(ip: string, now = Date.now()): void {
  attempts.delete(ip);
  // refund the attempt pre-counted before the KDF, but only inside the window it was counted in
  if (global.reset > now && global.count > 0) global.count--;
}

// ---- env ------------------------------------------------------------------

export function authConfigFromEnv(env = process.env): AuthConfig {
  return {
    ingestToken: env.DASH_INGEST_TOKEN?.trim() || undefined,
    allowedHosts: (env.DASH_ALLOWED_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean),
  };
}

/**
 * Rate-limit key. Next 16 route handlers expose no socket address, and Next only fills
 * X-Forwarded-For when the client didn't send one, so the header is spoofable. Default: one shared
 * 'direct' bucket. With DASH_TRUSTED_PROXY=<n> (number of reverse proxies in front, "true" = 1) use
 * the right-most untrusted hop: entry n from the end, each trusted proxy having appended one.
 */
export function clientIp(req: Request, env = process.env): string {
  const raw = env.DASH_TRUSTED_PROXY?.trim();
  if (!raw) return 'direct';
  // Strict: "true" = 1, a positive integer = that many proxies; anything else fails closed.
  const hops = raw === 'true' ? 1 : /^[1-9]\d*$/.test(raw) ? Number(raw) : 0;
  if (!hops) return 'direct';
  const parts = (req.headers.get('x-forwarded-for') ?? '').split(',').map(x => x.trim()).filter(Boolean);
  if (parts.length < hops) return 'direct';
  const ip = parts[parts.length - hops];
  return isIP(ip) ? ip : 'direct';
}
