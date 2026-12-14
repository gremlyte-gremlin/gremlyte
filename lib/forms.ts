import { NextResponse } from 'next/server';
import { acquireKdfSlot, clearLoginFailures, clientIp, loginBlocked, recordLoginFailure } from '@/lib/auth';

export const isForm = (req: Request) => /^(application\/x-www-form-urlencoded|multipart\/form-data)(;|$)/i.test(req.headers.get('content-type') ?? '');

// Relative Location: req.url's host is unreliable behind a reverse proxy.
export const seeOther = (location: string) => new NextResponse(null, {
  status: 303, headers: { Location: location, 'Cache-Control': 'no-store' },
});

export async function readFields(req: Request): Promise<Record<string, unknown>> {
  // These forms carry small text fields, not files. Bound unauthenticated setup/login bodies.
  const reader = req.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 64 * 1024) { await reader.cancel(); return {}; }
      chunks.push(value);
    }
    const body = new Response(Buffer.concat(chunks), { headers: { 'Content-Type': req.headers.get('content-type') ?? '' } });
    const value: unknown = isForm(req) ? Object.fromEntries(await body.formData()) : await body.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; } finally { reader.releaseLock(); }
}

export function formError(req: Request, page: string, error: string, status = 400) {
  return isForm(req) ? seeOther(page + (page.includes('?') ? '&' : '?') + 'error=' + encodeURIComponent(error)) : NextResponse.json({ error }, { status });
}

export function beginAttempt(req: Request) {
  const ip = clientIp(req);
  if (loginBlocked(ip)) return null;
  recordLoginFailure(ip);
  return () => clearLoginFailures(ip);
}

export async function withKdf<T>(run: () => Promise<T>): Promise<T | null> {
  const release = await acquireKdfSlot();
  if (!release) return null;
  try { return await run(); } finally { release(); }
}
