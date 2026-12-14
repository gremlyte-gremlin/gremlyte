import { seeOther } from '@/lib/forms';
import { sessionCookie, setSessionCookie } from '@/lib/session';
import { revokeSession } from '@/lib/users';

export async function POST() {
  revokeSession(await sessionCookie());
  return setSessionCookie(seeOther('/login'), '');
}
