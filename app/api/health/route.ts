import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Liveness only (Docker HEALTHCHECK). Public, so it reveals nothing; service status lives behind login at /api/infra.
export function GET() {
  return NextResponse.json({ ok: true });
}
