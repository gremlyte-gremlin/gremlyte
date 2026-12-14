// Adapted from pi-plan-limits, Copyright (c) 2026 Bishal Roy (MIT); see LICENSE-pi-plan-limits.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const object = v => v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
export const text = v => typeof v === 'string' && v.trim() ? v.trim() : undefined;
export const num = v => {
  const n = typeof v === 'number' || text(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
export const pct = n => Math.max(0, Math.min(100, n));
export const iso = v => {
  const n = num(v);
  const t = n === undefined ? Date.parse(text(v) ?? '') : n > 0 ? (n < 1e11 ? n * 1000 : n) : NaN;
  const s = new Date(t).toJSON();
  return s?.length === 24 ? s : undefined;
};
export const identity = body => text(body?.email) ?? text(body?.login) ?? text(body?.username) ?? text(body?.name);

export async function jsonFile(file) {
  try { return object(JSON.parse(await readFile(file, 'utf8'))); }
  catch { return undefined; }
}

export async function piCredential(provider) {
  const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent');
  return object((await jsonFile(join(dir, 'auth.json')))?.[provider]);
}

export function keychain(service, account) {
  if (process.platform !== 'darwin') return Promise.resolve(undefined);
  return new Promise(resolve => {
    const args = ['find-generic-password', '-s', service, ...(account ? ['-a', account] : []), '-w'];
    execFile('/usr/bin/security', args, { timeout: 5000, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? undefined : text(stdout)));
  });
}

export function jwt(token) {
  try { return object(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))); }
  catch { return undefined; }
}

export function jwtExpiry(token) {
  const exp = num(jwt(token)?.exp);
  return exp === undefined ? undefined : exp * 1000;
}

export async function firstCredential(sources, now = Date.now()) {
  let expired;
  for (const source of sources) {
    const cred = await source();
    if (!cred?.token) continue;
    if (cred.expiresAt !== undefined && cred.expiresAt <= now) {
      expired ??= cred;
    } else return cred;
  }
  return expired && { expired: true, plan: expired.plan };
}

export class HttpError extends Error {
  constructor(status, retryAfter) {
    super(`HTTP ${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export async function fetchJson(url, init = {}) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(res.status, res.headers.get('retry-after'));
  }
  return res.json();
}

export function backoffMs(failures, error, now = Date.now()) {
  const rate = error instanceof HttpError && error.status === 429;
  const exponential = Math.min(60, (rate ? 10 : 2) * 2 ** (failures - 1)) * 60_000;
  if (!rate || !error.retryAfter) return exponential;
  const secs = num(error.retryAfter);
  const retry = secs === undefined ? Date.parse(error.retryAfter) - now : secs * 1000;
  return Math.max(exponential, Number.isFinite(retry) ? Math.min(60 * 60_000, retry) : 0);
}
