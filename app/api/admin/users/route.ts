import { hashPassword, validRole } from '@/lib/auth';
import { formError, isForm, readFields, seeOther, withKdf } from '@/lib/forms';
import { currentUser } from '@/lib/session';
import { settingsHref } from '@/lib/settings-view';
import { createUser, listUsers, validPassword, validUsername } from '@/lib/users';

export async function GET() {
  if ((await currentUser())?.role !== 'admin') return Response.json({ error: 'forbidden' }, { status: 403 });
  return Response.json(listUsers(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  const error = (message: string, status?: number) => formError(req, settingsHref('users', { mode: 'add' }), message, status);
  if ((await currentUser())?.role !== 'admin') return error('Forbidden.', 403);
  const { username, role, password } = await readFields(req);
  if (!validUsername(username) || !validRole(role) || !validPassword(password)) return error('Enter a valid username, role and password.');
  const hash = await withKdf(() => hashPassword(password));
  if (!hash) return error('Try again in a moment.', 429);
  if ((await currentUser())?.role !== 'admin') return error('Forbidden.', 403);
  const id = createUser(username, role, hash);
  if (!id) return error('Username already exists.', 409);
  return isForm(req) ? seeOther(settingsHref('users', { row: id, saved: 'User added.' })) : Response.json({ id, username, role }, { status: 201 });
}
