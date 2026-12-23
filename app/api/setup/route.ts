import { hashPassword } from '@/lib/auth';
import { formError, readFields, seeOther, withKdf } from '@/lib/forms';
import { setSessionCookie } from '@/lib/session';
import { completeSetup, setupRequired, validPassword, validUsername } from '@/lib/users';

export async function POST(req: Request) {
  const error = (message: string, status?: number, field?: 'username' | 'password') =>
    formError(req, field ? `/setup?field=${field}` : '/setup', message, status);
  if (!setupRequired()) return Response.json({ error: 'not found' }, { status: 404 });
  const { username, password } = await readFields(req);
  if (!validUsername(username)) return error('Enter a username using 2–32 letters, numbers, dots, underscores, or hyphens.', 400, 'username');
  if (!validPassword(password)) return error('Use a password between 12 and 1024 characters.', 400, 'password');
  const hash = await withKdf(() => hashPassword(password));
  if (!hash) return error('Try again in a moment.', 429);
  const cookie = completeSetup(username, hash);
  if (!cookie) return error('Setup could not finish. Choose another username, or sign in if there is already an admin.', 409);
  return setSessionCookie(seeOther('/setup/sources'), cookie);
}
