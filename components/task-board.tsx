'use client';

import { Activity, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import { DndContext, pointerWithin, type DragEndEvent, PointerSensor, useSensor, useSensors, useDraggable, useDroppable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { agentKey, useRoster } from '@/lib/use-roster';
import { ActionRow, Btn, ErrorNote, InlineConfirm, Note, Panel, StatusGlyph, tuiInput, tuiSelect } from '@/components/tui';
import { relative } from '@/lib/time';

const COLUMNS = [
  { id: 'todo', label: 'To-Do' },
  { id: 'doing', label: 'Doing' },
  { id: 'done', label: 'Done' },
];

// Anyone on the roster can be assigned a task.
function useAssignees() {
  const { agents } = useRoster();
  return (agents ?? []).map(a => ({ key: agentKey(a), name: a.name }));
}

const priorityCls: Record<string, string> = { high: 'text-crit', normal: 'text-warn', low: 'text-ink-muted' };

interface Task {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  created_at?: string;
  assigned_to?: string;
  created_by?: string;
  updated_by?: string;
}

function TaskCard({ task, moving, readOnly, onMove, onDelete }: {
  task: Task;
  moving: boolean;
  readOnly: boolean;
  onMove: (id: string, status: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = () => { setConfirm(false); setError(''); requestAnimationFrame(() => trigger.current?.focus()); };
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, isDragging } = useDraggable({ id: task.id, disabled: moving || readOnly });
  const agent = useAssignees().find(a => a.key === task.assigned_to);
  const ts = task.created_at ? relative(task.created_at) : '';

  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform) }} className={`relative flex flex-col gap-1.5 border border-border bg-bg p-2 focus-within:border-accent ${isDragging ? 'z-10 opacity-80' : ''}`}>
      <div className="flex items-start gap-1">
        <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} disabled={moving || readOnly} tabIndex={-1} aria-label={`Drag ${task.title}`} title="Drag to move" className="-ml-1 cursor-grab touch-none px-1 text-ink-muted hover:text-ink active:cursor-grabbing disabled:opacity-50">
          <span aria-hidden="true">⠿</span>
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-sm text-ink [overflow-wrap:anywhere]">{task.title}</div>
          {task.description && <div className="mt-0.5 text-xs text-ink-muted [overflow-wrap:anywhere]">{task.description}</div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 text-xs">
        <span className={`uppercase ${priorityCls[task.priority] || priorityCls.normal}`}>{task.priority}</span>
        <StatusGlyph status={task.status} />
        {task.assigned_to && <span className="text-ink-muted">{agent?.name ?? task.assigned_to}</span>}
        {task.created_by && <span className="text-ink-faint">added by {task.created_by}</span>}
        {task.updated_by && task.updated_by !== task.created_by && <span className="text-ink-faint">changed by {task.updated_by}</span>}
        {ts && <span className="text-ink-faint">{ts}</span>}
      </div>
      {!readOnly && (confirm && task.status === 'done' ? <InlineConfirm
        prompt={<>Delete “{task.title}”? This permanently removes it from the Active board.</>}
        label="Confirm delete" busy={busy} cancel={cancel} onConfirm={async () => {
          setBusy(true); setError('');
          if (!await onDelete(task.id)) {
            setError('Could not confirm deletion. Check the Done lane before trying again.'); setBusy(false);
          }
        }} /> : <fieldset disabled={moving}><legend className="text-xs text-ink-muted">Task actions</legend><ActionRow>
        <select aria-label={`Status for ${task.title}`} value={task.status} onChange={async e => {
          setError('');
          if (!await onMove(task.id, e.target.value)) setError('Could not move this task. Check its current lane and try again.');
        }} className={`${tuiSelect} max-w-full min-h-11 py-0 text-xs md:min-h-0`}>
          {COLUMNS.map(column => <option key={column.id} value={column.id}>{column.label}</option>)}
        </select>
        {task.status === 'done' && <Btn ref={trigger} tone="crit" onClick={() => { setError(''); setConfirm(true); }} aria-label={`Delete ${task.title}`}>Delete</Btn>}
      </ActionRow></fieldset>)}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

function Column({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div ref={setNodeRef} className="min-w-0 pt-3">
      <Panel title={title} className={`flex min-h-24 flex-col gap-2 md:min-h-56 ${isOver ? 'border-accent' : ''}`}>
        {children}
      </Panel>
    </div>
  );
}

export function TaskBoard({ readOnly = false, active, onCount, promotionVersion }: {
  readOnly?: boolean; active: boolean; onCount: (count: number) => void; promotionVersion: number;
}) {
  const assignees = useAssignees();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPriority, setNewPriority] = useState('normal');
  const [newAssigned, setNewAssigned] = useState('');

  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const movePending = useRef(false);
  const readVersion = useRef(0);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const refresh = useCallback((signal?: AbortSignal) => {
    if (movePending.current) return;
    const version = ++readVersion.current;
    fetch('/api/tasks', { signal }).then(res => (res.ok ? res.json() : null)).then(data => {
      if (signal?.aborted || version !== readVersion.current) return;
      setLoadFailed(!Array.isArray(data));
      if (Array.isArray(data)) { setTasks(data); setLoaded(true); }
    }).catch(() => { if (!signal?.aborted && version === readVersion.current) setLoadFailed(true); });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const poll = () => refresh(controller.signal);
    poll();
    const iv = setInterval(poll, 10000);
    return () => {
      clearInterval(iv);
      controller.abort();
    };
  }, [refresh, promotionVersion]);
  useEffect(() => { if (loaded) onCount(tasks.length); }, [loaded, onCount, tasks.length]);

  const moveTask = async (id: string, status: string) => {
    const task = tasks.find(item => item.id === id);
    if (readOnly || movePending.current || !task || !COLUMNS.some(column => column.id === status)) return false;
    if (task.status === status) return true;

    // A poll started before this move must not put the card back in its old lane.
    movePending.current = true;
    readVersion.current++;
    setMoving(true);
    setMoveError('');
    try {
      const res = await fetch('/api/tasks', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
      });
      if (!res.ok) throw new Error();
      setTasks(current => current.map(item => item.id === id ? { ...item, status } : item));
      return true;
    } catch {
      return false;
    } finally {
      movePending.current = false;
      setMoving(false);
      refresh();
    }
  };

  const send = async (method: string, body: unknown) => {
    if (readOnly || movePending.current) return false;
    movePending.current = true;
    readVersion.current++;
    try {
      return (await fetch('/api/tasks', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).ok;
    } catch { return false; }
    finally { movePending.current = false; }
  };

  const [addError, setAddError] = useState('');
  const addTask = async () => {
    if (readOnly || !newTitle.trim() || movePending.current) return;
    setSaving(true); setAddError('');
    if (await send('POST', { title: newTitle, description: newDesc, priority: newPriority, assigned_to: newAssigned })) {
      setNewTitle(''); setNewDesc(''); setNewPriority('normal'); setNewAssigned(''); setShowAdd(false);
    } else setAddError('Could not confirm the task was added. Your draft is still here; check the board before trying again.');
    setSaving(false); refresh();
  };

  const deleteTask = async (id: string) => {
    const ok = await send('DELETE', { id });
    if (ok) {
      setTasks(t => t.filter(x => x.id !== id));
      requestAnimationFrame(() => addButton.current?.focus());
    }
    refresh();
    return ok;
  };
  const addButton = useRef<HTMLButtonElement>(null);

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over) return;
    if (!await moveTask(String(active.id), String(over.id))) {
      setMoveError('Could not move the task. Check its current lane and try again.');
    }
  };

  // Keep the data subscription alive on either Work tab; hide the UI without discarding drafts.
  return <Activity mode={active ? 'visible' : 'hidden'}>
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Btn ref={addButton} tone="accent" disabled={readOnly} onClick={() => setShowAdd(true)} aria-label="Add task">+ add task</Btn>
      </div>

      {showAdd && !readOnly && (
        <Panel title="New task">
          <div className="flex flex-col gap-3">
            <input maxLength={200} value={newTitle} onChange={e => setNewTitle(e.target.value)} aria-label="Task title" placeholder="Task title..." className={tuiInput} />
            <textarea value={newDesc} onChange={e => setNewDesc(e.target.value)} aria-label="Description" placeholder="Description (optional)..." rows={2} className={`${tuiInput} resize-none`} />
            <div className="flex flex-wrap gap-3">
              <select value={newPriority} onChange={e => setNewPriority(e.target.value)} aria-label="Priority" className={tuiSelect}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </select>
              <select value={newAssigned} onChange={e => setNewAssigned(e.target.value)} aria-label="Assignee" className={tuiSelect}>
                <option value="">Unassigned</option>
                {assignees.map(a => <option key={a.key} value={a.key}>{a.name}</option>)}
              </select>
            </div>
            {addError && <ErrorNote>{addError}</ErrorNote>}
            <ActionRow>
              <Btn tone="accent" disabled={saving || moving || !newTitle.trim()} onClick={addTask}>{saving ? 'Adding…' : 'Add task'}</Btn>
              <Btn touch disabled={saving} onClick={() => setShowAdd(false)}>Cancel</Btn>
            </ActionRow>
          </div>
        </Panel>
      )}

      {moving && <p role="status" className="text-xs text-ink-muted">Saving task move…</p>}
      {moveError && <p role="alert" className="text-sm text-crit">{moveError}</p>}
      {!loaded && !loadFailed && <Note>Loading tasks…</Note>}
      {loadFailed && <ActionRow><ErrorNote>Couldn’t load tasks.{loaded ? ' Showing the last board.' : ''} Retrying automatically.</ErrorNote>
        <Btn touch onClick={() => refresh()}>Retry tasks</Btn></ActionRow>}
      <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragEnd={handleDragEnd}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {COLUMNS.map(col => {
            const colTasks = tasks.filter(t => t.status === col.id);
            return (
              <Column key={col.id} id={col.id} title={`${col.label} (${colTasks.length})`}>
                {colTasks.length === 0 && loaded && !loadFailed && <div className="py-6 text-center text-xs text-ink-faint">{readOnly ? 'No tasks' : 'Drop here'}</div>}
                {colTasks.map(task => (
                  <TaskCard key={task.id} task={task} moving={moving} readOnly={readOnly} onMove={moveTask} onDelete={deleteTask} />
                ))}
              </Column>
            );
          })}
        </div>
      </DndContext>
    </div>
  </Activity>;
}
