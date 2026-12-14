import { currentUser } from '@/lib/session';

export async function GET() {
  const user = await currentUser();
  return user ? Response.json({ username: user.username, role: user.role }, { headers: { 'Cache-Control': 'no-store' } })
    : Response.json({ error: 'unauthorized' }, { status: 401 });
}
