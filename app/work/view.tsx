'use client';

import { Activity, useState } from 'react';
import { BacklogBoard } from '@/components/backlog-board';
import { TaskBoard } from '@/components/task-board';
import { useReadOnly } from '@/components/access';
import { FilterTabs, Note, PageHeader } from '@/components/tui';

// Backlog (ideas, manually prioritized) and Tasks (active work, Kanban) are
// genuinely different Redis data models, so they sit one tab apart. "Promote"
// on a backlog row bridges them: it creates a task and marks the item in-progress.

export default function WorkPage() {
  const readOnly = useReadOnly();
  const [tab, setTab] = useState<'backlog' | 'board'>('backlog');
  const [backlogCount, setBacklogCount] = useState<number | null>(null);
  const [taskCount, setTaskCount] = useState<number | null>(null);

  const [promotionVersion, setPromotionVersion] = useState(0);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Work" subtitle="Move active tasks between lanes. Backlog ideas stay separate until promoted." />
      {readOnly && <Note>Read-only access. Work items cannot be changed.</Note>}
      <FilterTabs
        value={tab}
        onChange={v => setTab(v as 'backlog' | 'board')}
        options={[
          { value: 'backlog', label: 'Backlog', count: backlogCount ?? undefined },
          { value: 'board', label: 'Active board', count: taskCount ?? undefined },
        ]}
      />
      <Activity mode={tab === 'backlog' ? 'visible' : 'hidden'}>
        <BacklogBoard readOnly={readOnly} onCount={setBacklogCount} onPromoted={() => setPromotionVersion(v => v + 1)} />
      </Activity>
      <TaskBoard readOnly={readOnly} active={tab === 'board'} onCount={setTaskCount} promotionVersion={promotionVersion} />
    </div>
  );
}
