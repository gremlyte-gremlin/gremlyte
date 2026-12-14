import { NextResponse } from 'next/server';
import { backupAndPrune, listBackups } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET: list current backups (newest first).
// POST: take a fresh snapshot now, prune to the last 5, return the result.
// Wired to a daily cron job (a daily cron job calling this route).

export async function GET() {
  return NextResponse.json({ backups: listBackups() });
}

export async function POST() {
  const result = backupAndPrune();
  return NextResponse.json(result);
}
