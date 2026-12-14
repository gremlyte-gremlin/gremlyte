import type { Metadata } from 'next';
import { ActionRow, BtnLink, Gremlet, HistoryBack, PageHeader, Stack } from '@/components/tui';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return <Stack narrow>
    <PageHeader title="404: page not found" subtitle="This link may be outdated or the page may have been removed." />
    <ActionRow><BtnLink href="/" tone="accent">Back to Overview</BtnLink><HistoryBack /></ActionRow>
    <Gremlet />
  </Stack>;
}
