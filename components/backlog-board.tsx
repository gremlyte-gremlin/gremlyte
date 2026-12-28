'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { DndContext, type DragEndEvent, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { usePollState } from '@/lib/use-poll';
import { BACKLOG_CATEGORIES, BACKLOG_STATUSES, type BacklogItem } from '@/lib/backlog';
import { ActionRow, Btn, ErrorNote, Facts, Field, FilterTabs, InlineConfirm, Note, Panel, SelectField, Spinner, StatusGlyph, TextField, tuiSelect } from '@/components/tui';

const statusOptions = BACKLOG_STATUSES.map((value, i) => ({ value, label: ['Backlog', 'In progress', 'Done'][i] }));
const statusLabel = (status: string) => statusOptions.find(o => o.value === status)?.label ?? status;
const categoryOptions = BACKLOG_CATEGORIES.map(value => ({ value, label: value }));
const filters = [{ value: 'all', label: 'All' }, ...statusOptions];
const emptyDraft = { title: '', description: '', category: 'side-project', status: 'backlog' };

type Selection = { id: string; mode: 'read' | 'edit' | 'delete' };

function BacklogRow({ item, rank, dragDisabled, open, onSelect, inspectorId, statusDisabled, onStatus }: {
  item: BacklogItem; rank: number; dragDisabled: boolean; open: boolean; onSelect: () => void; inspectorId: string;
  statusDisabled: boolean; onStatus?: (status: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: dragDisabled });
  return <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
    className={`border-b border-border px-1 py-2 text-sm ${open ? 'bg-accent-soft' : ''}`}>
    <div className="flex min-w-0 items-start gap-2">
      <button {...attributes} {...listeners} type="button" tabIndex={-1} disabled={dragDisabled} aria-label={`Drag to reorder ${item.title}`}
        className="cursor-grab touch-none px-1 text-ink-muted disabled:opacity-40"><span aria-hidden="true">⠿</span></button>
      <span className="shrink-0 text-ink-muted tabular-nums">{rank}.</span>
      <div className="min-w-0 flex-1">
        <p className="[overflow-wrap:anywhere]">{item.title}</p>
        {item.description && <Note>{item.description}</Note>}
      </div>
    </div>
    <ActionRow>
      {onStatus ? <select aria-label={`Status for ${item.title}`} value={item.status} disabled={statusDisabled}
        onChange={e => onStatus(e.target.value)} className={`${tuiSelect} max-w-full min-h-11 py-0 text-xs md:min-h-0`}>
        {statusOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select> : <StatusGlyph status={item.status} label={statusLabel(item.status)} />}
      <Btn touch aria-label={`Inspect ${item.title}`} aria-expanded={open} aria-controls={open ? inspectorId : undefined}
        data-inspect={item.id} onClick={onSelect}>Inspect</Btn>
    </ActionRow>
  </li>;
}

export function BacklogBoard({ onCount, onPromoted, readOnly = false }: { readOnly?: boolean; onCount?: (n: number) => void; onPromoted?: () => void }) {
  const [items, setItems] = useState<BacklogItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState('all');
  const [selection, setSelection] = useState<Selection>();
  const [draft, setDraft] = useState(emptyDraft);
  const [original, setOriginal] = useState(emptyDraft);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const drawer = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const inspectorId = useId();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/backlog', { signal, cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error();
      if (signal?.aborted) return;
      setItems(data);
      setLoaded(true);
      setLoadFailed(false);
    } catch {
      if (!signal?.aborted) setLoadFailed(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const start = setTimeout(() => void refresh(controller.signal), 0);
    return () => { clearTimeout(start); controller.abort(); };
  }, [refresh]);
  useEffect(() => { if (loaded) onCount?.(items.length); }, [items.length, loaded, onCount]);

  // Agents change the backlog too, so keep it current. A poll that lands during a write is dropped; the next one catches up.
  const polled = usePollState<BacklogItem[]>('/api/backlog', 10_000).data;
  const [seen, setSeen] = useState(polled);
  if (polled !== seen) {
    setSeen(polled);
    if (!busy && Array.isArray(polled)) { setItems(polled); setLoaded(true); setLoadFailed(false); }
  }

  const selected = items.find(i => i.id === selection?.id);
  const idx = selected ? items.indexOf(selected) : -1;
  const visible = filter === 'all' ? items : items.filter(i => i.status === filter);
  const select = (value?: Selection, restore = false) => {
    setSelection(value); setError(''); setNotice('');
    if (value?.mode !== 'delete' && (value || restore)) requestAnimationFrame(() => {
      if (value) drawer.current?.focus();
      else (Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button[data-inspect]') ?? [])
        .find(control => control.dataset.inspect === selection?.id) ?? add.current)?.focus();
    });
  };

  const send = (url: string, method: string, data: unknown) => fetch(url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });

  const write = async (operation: () => Promise<void>, failure: string) => {
    if (readOnly || pending.current) return false;
    pending.current = true;
    setBusy(true); setError(''); setNotice('');
    try { await operation(); return true; }
    catch { setError(failure); return false; }
    finally { pending.current = false; setBusy(false); }
  };

  const mutate = (method: string, body: unknown, failure: string, success: () => void) => write(async () => {
    const res = await send('/api/backlog', method, body);
    if (!res.ok) throw new Error();
    success();
  }, failure);

  const reorder = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    const [moved] = next.splice(from, 1); next.splice(to, 0, moved);
    void mutate('PATCH', { order: next.map(i => i.id) }, 'Could not reorder the backlog. Check the current order and try again.', () => setItems(next));
  };

  const save = async () => {
    if (!selection || !draft.title.trim()) return;
    const { id } = selection;
    // Send only what was edited, so saving can't undo a change an agent made meanwhile.
    const changed = Object.fromEntries((['title', 'description', 'category', 'status'] as const)
      .filter(key => draft[key] !== original[key]).map(key => [key, draft[key]]));
    if (await mutate(id ? 'PUT' : 'POST', id ? { ...changed, id } : draft,
      id ? 'Could not save this backlog item. Your edits are still here; try again.'
        : 'Could not confirm the backlog item was added. Check the backlog before trying again.', () => {})) {
      select(id ? { id, mode: 'read' } : undefined, true);
      setNotice(id ? 'Backlog item saved.' : 'Backlog item added.');
      void refresh();
      if (id && changed.status) onPromoted?.();
    }
  };

  const move = (id: string, status: string) => void mutate('PUT', { id, status },
    'Could not confirm the move. Try again or check the current status.', () => {
      setItems(prev => prev.map(i => i.id === id ? { ...i, status } : i));
      setNotice(`Status changed to ${statusLabel(status)}.`);
      onPromoted?.();
    });

  const promote = (item: BacklogItem) => void write(async () => {
    const res = await send('/api/backlog', 'PUT', { id: item.id, promote: true });
    if (res.status === 409) { setError('This item was already moved to the board or finished. The list is now up to date.'); void refresh(); return; }
    if (!res.ok) throw new Error();
    onPromoted?.();
    setItems(prev => prev.map(i => i.id === item.id ? { ...i, status: 'in-progress' } : i));
    setNotice('Moved to To-Do on the Active board.');
  }, 'Could not confirm the move. Check the Active board before trying again.');

  const remove = (item: BacklogItem) => void mutate('DELETE', { id: item.id },
    'Could not confirm deletion. Check the backlog before trying again.', () => {
      setItems(prev => prev.filter(i => i.id !== item.id)); select(undefined, true); setNotice('Backlog item deleted.');
    });

  const drag = ({ active, over }: DragEndEvent) => {
    if (over) reorder(items.findIndex(i => i.id === active.id), items.findIndex(i => i.id === over.id));
  };
  const open = Boolean(selection && (selected || selection.mode === 'edit' && !selection.id));

  return <div className="flex min-w-0 flex-col gap-4">
    <Note>Top of the list is highest priority. Change status here, or inspect an item to reorder it or move it to To-Do. Linked tasks stay in sync with the Active board.</Note>
    <FilterTabs value={filter} onChange={setFilter} options={filters.map(f => ({ ...f,
      count: loaded ? (f.value === 'all' ? items.length : items.filter(i => i.status === f.value).length) : undefined,
    }))} />
    <Panel title="Backlog" rightAction right={<Btn ref={add} tone="accent" disabled={readOnly || busy || !loaded} onClick={() => {
      setDraft(emptyDraft); select({ id: '', mode: 'edit' });
    }}>+ Add backlog item</Btn>}>
      {loadFailed && <ActionRow>
        <ErrorNote>Couldn’t load the backlog.{loaded ? ' Showing the last list.' : ' Check your connection.'}</ErrorNote>
        <Btn touch disabled={busy || loading} onClick={() => { setLoading(true); void refresh(); }}>Retry backlog</Btn>
      </ActionRow>}
      {!open && error && <ErrorNote>{error}</ErrorNote>}
      {!open && notice && <div role="status"><Note>{notice}</Note></div>}
      {filter !== 'all' && <Note>Drag reordering is off while filtered. Inspect an item to move it up or down.</Note>}
      <div ref={list}>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drag}>
          <SortableContext items={visible.map(i => i.id)} strategy={verticalListSortingStrategy}>
            <ul>
              {loading && <li><Note><Spinner /> Loading backlog…</Note></li>}
              {loaded && !loading && !visible.length && <li><Note>No items in this view.</Note></li>}
              {visible.map(item => <BacklogRow key={item.id} item={item} rank={items.indexOf(item) + 1}
                dragDisabled={filter !== 'all' || readOnly || busy} inspectorId={inspectorId} open={selection?.id === item.id}
                statusDisabled={busy || (selection?.id === item.id && selection.mode === 'edit')}
                onStatus={readOnly ? undefined : status => move(item.id, status)}
                onSelect={() => { if (!pending.current) select({ id: item.id, mode: 'read' }); }} />)}
            </ul>
          </SortableContext>
        </DndContext>
      </div>
    </Panel>
    {open && selection && <Panel title="Backlog item" right={<Btn disabled={busy} onClick={() => select(undefined, true)}>Close</Btn>}>
      <div id={inspectorId} ref={drawer} tabIndex={-1} role="group" aria-label={selected?.title ?? 'New backlog item'} className="flex min-w-0 flex-col gap-3"
        onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented && !busy) { e.preventDefault(); select(undefined, true); } }}>
        {selected && <h3 className="[overflow-wrap:anywhere]">{selected.title}</h3>}
        {selection.mode === 'edit' && !readOnly ? <>
          <Field label="Title" maxLength={200} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} />
          <TextField label="Description (optional)" value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} rows={3} />
          <SelectField label="Category" options={categoryOptions} value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })} />
          <SelectField label="Status" options={statusOptions} value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value })} />
          <ActionRow><Btn tone="accent" disabled={busy || !draft.title.trim()} onClick={save}>{busy ? 'Saving…' : 'Save item'}</Btn>
            <Btn touch disabled={busy} onClick={() => select(selected ? { id: selected.id, mode: 'read' } : undefined, true)}>Cancel</Btn></ActionRow>
        </> : selected && (selection.mode === 'delete' && !readOnly ?
          <InlineConfirm prompt={<>Delete “{selected.title}”? This permanently removes it from the backlog.</>}
            busy={busy} label="Confirm delete" onConfirm={() => remove(selected)} cancel={() => select({ id: selected.id, mode: 'read' })} />
          : <>
            <Facts items={[[ 'Status', statusLabel(selected.status)], ['Category', selected.category], ['Priority rank', idx + 1]]} />
            {selected.description && <Note>{selected.description}</Note>}
            {!readOnly && <>
              <fieldset disabled={busy}><legend>Item actions</legend><ActionRow>
                {selected.status === 'backlog' && <Btn tone="accent" onClick={() => promote(selected)}>Move to Active board</Btn>}
                <Btn touch onClick={() => { setDraft(selected); setOriginal(selected); select({ id: selected.id, mode: 'edit' }); }}>Edit</Btn>
                <Btn tone="crit" onClick={() => select({ id: selected.id, mode: 'delete' })}>Delete</Btn>
              </ActionRow></fieldset>
              <fieldset disabled={busy}><legend>Priority order</legend><ActionRow>
                <Btn touch disabled={idx <= 0} onClick={() => reorder(idx, idx - 1)}>Move up</Btn>
                <Btn touch disabled={idx === items.length - 1} onClick={() => reorder(idx, idx + 1)}>Move down</Btn>
                <Btn touch disabled={idx <= 0} onClick={() => reorder(idx, 0)}>Move to top</Btn>
              </ActionRow></fieldset>
            </>}
          </>)}
        {error && <ErrorNote>{error}</ErrorNote>}
        {notice && <div role="status"><Note>{notice}</Note></div>}
      </div>
    </Panel>}
  </div>;
}
