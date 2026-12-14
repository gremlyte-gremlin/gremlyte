import type { Metadata } from 'next';
import { PageHeader, Stack } from '@/components/tui';
import { UsersTable } from '@/components/users-table';
import { SourcesSettings } from '@/components/source-forms';
import { InfraSettings } from '@/components/infra-settings';
import { SettingsTabs } from './tabs';
import { getConfig } from '@/lib/connectors/config';
import { sourceView } from '@/lib/managed-config';
import { currentUser } from '@/lib/session';
import { listUsers } from '@/lib/users';
import { redirect } from 'next/navigation';

export const metadata: Metadata = { title: 'Settings' };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string; infraSaved?: string }> }) {
  const user = await currentUser();
  if (user?.role !== 'admin') redirect('/');
  const { tab, infraSaved } = await searchParams;
  const activeTab = tab === 'users' ? 'users' : tab === 'infra' || (!tab && infraSaved) ? 'infra' : 'sources';
  return <Stack>
    <PageHeader title="Settings" subtitle="Manage access, agent sources and service checks." />
    <SettingsTabs tab={activeTab} />
    {activeTab === 'users' ? <UsersTable rows={listUsers()} actorId={user.id} />
      : activeTab === 'infra' ? <InfraSettings checks={getConfig().infra} />
        : <SourcesSettings sources={getConfig().connectors.map(sourceView)} />}
  </Stack>;
}
