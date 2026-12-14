import { NextResponse } from 'next/server';
import { hashPassword, verifyPassword } from '@/lib/auth';
import { beginAttempt, formError, isForm, readFields, seeOther, withKdf } from '@/lib/forms';
import { currentUser, setSessionCookie } from '@/lib/session';
import { changeOwnPassword, credentials, validPassword } from '@/lib/users';

export async function POST(req: Request) {
  const error = (message: string, status?: number, field?: 'current' | 'password' | 'confirm') =>
    formError(req, field ? `/account?field=${field}` : '/account', message, status);
  const user = await currentUser();
  if (!user) return error('Sign in first.', 401);
  const success = beginAttempt(req);
  if (!success) return error('Too many attempts. Try again later.', 429);
  const { current, password, confirm } = await readFields(req);
  if (typeof current !== 'string' || !current || current.length > 1024) return error('Enter your current password.', 400, 'current');
  if (!validPassword(password)) return error('Use a new password between 12 and 1024 characters.', 400, 'password');
  if (confirm !== password) return error('Passwords do not match. Enter the same new password twice.', 400, 'confirm');
  const stored = credentials(user.username);
  const hash = stored?.id === user.id && await withKdf(async () =>
    await verifyPassword(current, stored.password_hash) ? hashPassword(password) : false);
  if (hash === null) return error('Try again in a moment.', 429);
  if (!hash || !stored) return error('Incorrect current password. Check it and try again.', 403, 'current');
  if ((await currentUser())?.id !== user.id || !changeOwnPassword(user.id, stored.password_hash, hash)) return error('Sign in and try again.', 409);
  success();
  return setSessionCookie(isForm(req) ? seeOther('/login?changed=1') : new NextResponse(null, { status: 204 }), '');
}
