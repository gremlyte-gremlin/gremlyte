import { hashPassword } from '@/lib/auth';
import { beginAttempt, formError, readFields, seeOther, withKdf } from '@/lib/forms';
import { setSessionCookie } from '@/lib/session';
import { completeSetup, matchSetupCode, setupRequired, validPassword, validUsername } from '@/lib/users';

export async function POST(req: Request) {
  const error = (message: string, status?: number, field?: 'code' | 'username' | 'password' | 'confirm') =>
    formError(req, field ? `/setup?field=${field}` : '/setup', message, status);
  if (!setupRequired()) return Response.json({ error: 'not found' }, { status: 404 });
  const success = beginAttempt(req);
  if (!success) return error('Too many attempts. Try again later.', 429);
  const { code, username, password, confirm } = await readFields(req);
  if (typeof code !== 'string' || code.length > 32 || !matchSetupCode(code)) return error('Incorrect setup code. Check the server logs.', 400, 'code');
  if (!validUsername(username)) return error('Enter a username using 2–32 letters, numbers, dots, underscores, or hyphens.', 400, 'username');
  if (!validPassword(password)) return error('Use a password between 12 and 1024 characters.', 400, 'password');
  if (confirm !== password) return error('Passwords do not match. Enter the same password twice.', 400, 'confirm');
  const hash = await withKdf(() => hashPassword(password));
  if (!hash) return error('Try again in a moment.', 429);
  const cookie = completeSetup(code, username, hash);
  if (!cookie) return error('Setup could not finish. Check the code or choose another username.', 409);
  success();
  return setSessionCookie(seeOther('/setup/sources'), cookie);
}
