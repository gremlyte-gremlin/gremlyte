import type { Metadata } from 'next';
import { PageHeader, Panel, Stack } from '@/components/tui';
import { PasswordChangeForm } from './password-form';
import { currentUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Account' };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string; field?: string }> }) {
  const user = await currentUser();
  const { error, field } = await searchParams;
  return <Stack narrow>
    <PageHeader title="Your account" subtitle={user && `${user.username} (${user.role})`} />
    <Panel title="Change password">
      <PasswordChangeForm field={field} error={error} />
    </Panel>
  </Stack>;
}
