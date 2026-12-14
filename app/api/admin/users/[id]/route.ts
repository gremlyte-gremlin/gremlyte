import { hashPassword, validRole } from '@/lib/auth';
import { formError, isForm, readFields, seeOther, withKdf } from '@/lib/forms';
import { currentUser } from '@/lib/session';
import { settingsHref } from '@/lib/settings-view';
import { changeUser, validPassword } from '@/lib/users';

type Context = { params: Promise<{ id: string }> };

async function mutate(req: Request, context: Context) {
  if ((await currentUser())?.role !== 'admin') return formError(req, settingsHref('users'), 'Forbidden.', 403);
  const { id } = await context.params;
  const { action, role, disabled, password } = req.method === 'DELETE' ? {} : await readFields(req);
  const form = isForm(req);
  const deleting = req.method === 'DELETE' || (form && action === 'delete');
  const mode = deleting ? 'remove' : password !== undefined ? 'password' : disabled !== undefined ? 'disable' : 'role';
  const error = (message: string, status?: number) => formError(req, settingsHref('users', { row: id, mode }), message, status);
  const disable = form && typeof disabled === 'string' && ['true', 'false'].includes(disabled) ? disabled === 'true' : disabled;
  if (!deleting && ((role !== undefined && !validRole(role)) || (disable !== undefined && typeof disable !== 'boolean') ||
      (password !== undefined && !validPassword(password)) || [role, disable, password].every(v => v === undefined))) {
    return error('Enter a valid account change.');
  }
  const hash = validPassword(password) && !deleting ? await withKdf(() => hashPassword(password)) : undefined;
  if (hash === null) return error('Try again in a moment.', 429);
  const actor = await currentUser();
  if (actor?.role !== 'admin') return error('Forbidden.', 403);
  const result = changeUser(actor.id, id, deleting ? 'delete' : {
    role: validRole(role) ? role : undefined, disabled: typeof disable === 'boolean' ? disable : undefined, hash,
  });
  switch (result) {
    case 'last-admin': return error('Keep at least one enabled administrator.', 409);
    case 'self': return error('You cannot delete your own account.', 409);
    case 'not-found': return error('User not found.', 404);
    case 'forbidden': return error('Forbidden.', 403);
    default: return form ? seeOther(settingsHref('users', { row: deleting ? undefined : id, saved: deleting ? 'User deleted.' : 'User updated.' }))
      : new Response(null, { status: 204 });
  }
}

export const PATCH = mutate;
export const DELETE = mutate;
export const POST = mutate;
