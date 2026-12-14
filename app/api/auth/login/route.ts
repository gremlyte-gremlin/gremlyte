import { verifyPassword } from '@/lib/auth';
import { beginAttempt, readFields, seeOther, withKdf } from '@/lib/forms';
import { sessionCookie, setSessionCookie } from '@/lib/session';
import { createSession, credentials, revokeSession, validUsername } from '@/lib/users';

// Do the same KDF for an unknown username (or disabled account).
const DUMMY_HASH = 'scrypt$131072$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function POST(req: Request) {
  const success = beginAttempt(req);
  if (!success) return seeOther('/login?error=rate');
  const { username, password } = await readFields(req);
  if (!validUsername(username) || typeof password !== 'string' || !password || password.length > 1024) return seeOther('/login?error=1');
  const user = credentials(username);
  const verified = await withKdf(() => verifyPassword(password, user?.password_hash ?? DUMMY_HASH));
  if (verified === null) return seeOther('/login?error=rate');
  if (!verified || !user) return seeOther('/login?error=1');
  const oldCookie = await sessionCookie();
  const cookie = createSession(user.id, user.password_hash);
  if (!cookie) return seeOther('/login?error=1');
  revokeSession(oldCookie);
  success();
  return setSessionCookie(seeOther('/'), cookie);
}
