import { NextResponse, type NextRequest } from 'next/server';
import { approvalCheckPath, authConfigFromEnv, decide, SESSION_COOKIE } from '@/lib/auth';
import { getConfig } from '@/lib/connectors/config';
import { resolveIngestToken } from '@/lib/connectors/ingest';
import { lookupSession, setupRequired } from '@/lib/users';

// Next 16 renamed middleware.ts -> proxy.ts (Node runtime). Gates every page and
// /api route behind a session cookie or bearer token; see lib/auth.ts.
function isConnectorToken(token: string): boolean {
  try { return resolveIngestToken(token, getConfig()) !== null; } catch { return false; } // bad config: fail closed
}

export function proxy(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const mcp = pathname === '/mcp'; // Covered by the non-static matcher below.
  const user = mcp ? null : lookupSession(req.cookies.get(SESSION_COOKIE)?.value);

  const decision = decide({
    method: req.method,
    pathname,
    host: req.headers.get('host'),
    origin: req.headers.get('origin'),
    session: user && { userId: user.id, role: user.role },
    setupMode: setupRequired(),
    authorization: req.headers.get('authorization'),
  }, { ...authConfigFromEnv(), isConnectorToken });

  const headers = mcp || (req.method === 'GET' && approvalCheckPath(pathname)) ? { 'Cache-Control': 'no-store' } : undefined;
  switch (decision) {
    case 'allow': return NextResponse.next();
    case 'login':
    case 'home':
    case 'setup': { // Next's proxy requires an absolute Location; preserve the public host behind a reverse proxy.
      const host = req.headers.get('host');
      if (!host || !/^(?:[a-z\d.-]+|\[[\da-f:.]+\])(?::\d+)?$/i.test(host)) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
      const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0].trim();
      const protocol = forwarded === 'https' || forwarded === 'http' ? forwarded + ':' : req.nextUrl.protocol;
      const path = decision === 'home' ? '/' : '/' + decision;
      try {
        return NextResponse.redirect(new URL(protocol + '//' + host + path), { status: 303, headers: { 'Cache-Control': 'no-store' } });
      } catch {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
    }
    case 'setup-required': return NextResponse.json({ error: 'setup required' }, { status: 503, headers });
    case 'not-found': return NextResponse.json({ error: 'not found' }, { status: 404, headers });
    case 'unauthorized': return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers });
    default: return NextResponse.json({ error: 'forbidden' }, { status: 403, headers });
  }
}

export const config = {
  // Every /api route is always checked; elsewhere skip Next static assets and public-folder files.
  matcher: ['/((?!_next/static|_next/image)(?:api(?:/.*)?|(?!.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|txt|woff2?)$).*))'],
};
