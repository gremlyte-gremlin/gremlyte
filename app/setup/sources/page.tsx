import type { Metadata } from 'next';
import { PageHeader, Stack } from '@/components/tui';
import { AddSources } from '@/components/source-forms';
import { currentUser } from '@/lib/session';
import { redirect } from 'next/navigation';

export const metadata: Metadata = { title: 'Connect a source' };

export default async function SetupSourcesPage() {
  if ((await currentUser())?.role !== 'admin') redirect('/');
  return <Stack narrow>
    <PageHeader title="Connect a source (optional)" subtitle="Step 2 of 2 · Add a source now or set one up later in Settings." />
    <AddSources setup />
  </Stack>;
}
