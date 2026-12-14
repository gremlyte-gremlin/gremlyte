import { cookies } from 'next/headers';
import { SESSION_COOKIE, SESSION_TTL_SEC } from '@/lib/auth';
import { lookupSession } from '@/lib/users';
import type { NextResponse } from 'next/server';

export async function sessionCookie() {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

export async function currentUser() {
  return lookupSession(await sessionCookie());
}

export async function canDecide() {
  const user = await currentUser();
  return user?.role === 'admin' || user?.role === 'member';
}

export function setSessionCookie(response: NextResponse, value: string) {
  response.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true, sameSite: 'lax', secure: process.env.DASH_COOKIE_SECURE === 'true',
    path: '/', maxAge: value ? SESSION_TTL_SEC : 0,
  });
  return response;
}
