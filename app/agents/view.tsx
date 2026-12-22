'use client';

import { Suspense, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { AgentRoster, type ActivityItem } from '@/components/agent-table';
import { PageHeader, Spinner } from '@/components/tui';
import { sortByTeam, useRoster } from '@/lib/use-roster';
import { usePoll } from '@/lib/use-poll';

export default function AgentsPage() {
  return <Suspense fallback={<Spinner label="Loading agents" />}><AgentsRoute /></Suspense>;
}

function AgentsRoute() {
  const agentId = useSearchParams().get('agent');
  return <AgentsView key={agentId ?? ''} agentId={agentId} />;
}

function AgentsView({ agentId }: { agentId: string | null }) {
  const { agents, errors, history } = useRoster();
  const activity = usePoll<ActivityItem[]>('/api/activity', 10000);
  const sorted = useMemo(() => sortByTeam(agents ?? []), [agents]);
  return (
    <>
      <PageHeader title="Agents" subtitle="Every agent from your connected sources, in the groups you choose." />
      <AgentRoster agents={sorted} loading={agents === null} errors={errors} history={history} activity={activity}
        variant="full" agentId={agentId} />
    </>
  );
}
