// Work items: the active board (tasks) and the backlog. Shared by the dashboard routes and the agent API.
// Takes the Redis client as an argument so tests can pass a fake.
import type Redis from 'ioredis';
import { BACKLOG_INDEX_KEY, isCategory, isStatus, itemKey, type BacklogStatus } from './backlog.ts';

type Store = Pick<Redis, 'hset' | 'hgetall' | 'exists' | 'zadd' | 'zcard' | 'zrange' | 'zrevrange'>;
type Input = Record<string, unknown>;
export type WorkItem = { id: string } & Record<string, string>;

/** An error whose message is safe to show to the caller. */
export class WorkError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.name = 'WorkError'; this.status = status; }
}

export const TASK_INDEX_KEY = 'tasks:index';
export const taskKey = (id: string) => `task:${id}`;
const TASK_STATUSES = ['todo', 'doing', 'done'];
const PRIORITIES = ['low', 'normal', 'high'];
const MAX = { title: 200, description: 5000, assigned_to: 200 };

function text(input: Input, field: keyof typeof MAX): string {
  const value = input[field];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new WorkError(`${field} must be a string`);
  return value.trim().slice(0, MAX[field]);
}
function title(input: Input): string {
  return text(input, 'title') || (() => { throw new WorkError('title is required'); })();
}
/** Without a fallback, a missing or null value is an error. */
function oneOf(input: Input, field: string, allowed: string[], fallback?: string): string {
  const value = input[field];
  if (fallback !== undefined && (value === undefined || value === null)) return fallback;
  if (typeof value !== 'string' || !allowed.includes(value)) throw new WorkError(`${field} must be one of: ${allowed.join(', ')}`);
  return value;
}

async function load(db: Store, index: string, key: (id: string) => string): Promise<WorkItem[]> {
  const ids = await db.zrange(index, 0, -1);
  const items = await Promise.all(ids.map(async id => ({ ...(await db.hgetall(key(id))), id }) as WorkItem));
  return items.filter(item => item.title); // drop index entries whose hash is gone
}
export const listTasks = (db: Store) => load(db, TASK_INDEX_KEY, taskKey);

export async function createTask(db: Store, input: Input, createdBy = '', updatedBy = ''): Promise<WorkItem> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const task = {
    title: title(input), description: text(input, 'description'), status: oneOf(input, 'status', TASK_STATUSES, 'todo'),
    priority: oneOf(input, 'priority', PRIORITIES, 'normal'), assigned_to: text(input, 'assigned_to'),
    created_by: createdBy, updated_by: updatedBy, created_at: now, updated_at: now,
  };
  await db.hset(taskKey(id), task);
  await db.zadd(TASK_INDEX_KEY, Date.now(), id);
  return { id, ...task };
}

/** `updatedBy` is the last agent to change the task. Dashboard edits leave it alone, so agent changes stay visible. */
export async function updateTask(db: Store, id: string, input: Input, updatedBy?: string): Promise<WorkItem> {
  if (!(await db.exists(taskKey(id)))) throw new WorkError('not found', 404);
  const updates: Record<string, string> = { updated_at: new Date().toISOString(), ...(updatedBy && { updated_by: updatedBy }) };
  if (input.title !== undefined) updates.title = title(input);
  if (input.description !== undefined) updates.description = text(input, 'description');
  if (input.assigned_to !== undefined) updates.assigned_to = text(input, 'assigned_to');
  if (input.status !== undefined) updates.status = oneOf(input, 'status', TASK_STATUSES);
  if (input.priority !== undefined) updates.priority = oneOf(input, 'priority', PRIORITIES);
  await db.hset(taskKey(id), updates);
  const task = { ...(await db.hgetall(taskKey(id))), id } as WorkItem;
  // Keep the backlog item it came from in step. Skip one that was deleted: writing would bring it back.
  if (updates.status && task.backlog_id && await db.exists(itemKey(task.backlog_id))) {
    await db.hset(itemKey(task.backlog_id), { status: updates.status === 'done' ? 'done' : 'in-progress', updated_at: updates.updated_at });
  }
  return task;
}

export async function createBacklogItem(db: Store, input: Input, createdBy = ''): Promise<WorkItem> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const item = {
    title: title(input), description: text(input, 'description'),
    category: isCategory(input.category) ? input.category : 'side-project',
    status: isStatus(input.status) ? input.status : 'backlog',
    created_by: createdBy, created_at: now, updated_at: now,
  };
  await db.hset(itemKey(id), item);
  // New items land at the bottom of the priority order.
  const lowest = await db.zrevrange(BACKLOG_INDEX_KEY, 0, 0, 'WITHSCORES');
  await db.zadd(BACKLOG_INDEX_KEY, lowest.length === 2 ? Number(lowest[1]) + 1 : 0, id);
  return { id, ...item };
}

/** Put a backlog item on the board, reusing the task it already has, and link the two so later moves reach both. */
async function putOnBoard(db: Store, item: Record<string, string>, id: string, input: Input, by: string): Promise<WorkItem> {
  const reuse = item.task_id && await db.exists(taskKey(item.task_id));
  const task = reuse ? await updateTask(db, item.task_id, input, by)
    : await createTask(db, { title: item.title, description: item.description, ...input }, item.created_by, by);
  await db.hset(taskKey(task.id), { backlog_id: id });
  await db.hset(itemKey(id), { status: 'in-progress', task_id: task.id, updated_at: new Date().toISOString(), ...(by && { updated_by: by }) });
  return { ...task, backlog_id: id };
}

/** Change a backlog item's status, and its task's lane with it. The task is never deleted. */
export async function moveBacklogItem(db: Store, id: string, status: BacklogStatus, by = ''): Promise<void> {
  const item = await db.hgetall(itemKey(id));
  if (!item.title) throw new WorkError('not found', 404);
  if (item.status === status) return;
  if (status === 'in-progress') { await putOnBoard(db, item, id, { status: 'doing' }, by); return; }
  const change = { updated_at: new Date().toISOString(), ...(by && { updated_by: by }) };
  if (item.task_id && await db.exists(taskKey(item.task_id))) {
    await db.hset(taskKey(item.task_id), { ...change, status: status === 'done' ? 'done' : 'todo' });
  }
  await db.hset(itemKey(id), { ...change, status });
}

/** Move a backlog item to the board. The task remembers who wrote the idea, and an item already there is refused. */
export async function promoteBacklogItem(db: Store, id: string, input: Input = {}, by = ''): Promise<WorkItem> {
  const item = await db.hgetall(itemKey(id));
  if (!item.title) throw new WorkError('not found', 404);
  if (item.status !== 'backlog') throw new WorkError('this backlog item was already moved to the board or finished', 409);
  return putOnBoard(db, item, id, { status: 'todo', ...input }, by);
}

// ---- agent view: one list, where status "backlog" means the Backlog tab ----

const AGENT_STATUSES = ['backlog', ...TASK_STATUSES];
/** Stops a looping agent from filling the board. People can still add items in the dashboard. */
export const MAX_AGENT_ITEMS = 1000;

async function checkRoom(db: Store, index: string) {
  if ((await db.zcard(index)) >= MAX_AGENT_ITEMS) throw new WorkError(`the board is full (${MAX_AGENT_ITEMS} items); ask the user to delete some`, 429);
}
function backlogOnly(input: Input) {
  if (text(input, 'assigned_to') || oneOf(input, 'priority', PRIORITIES, 'normal') !== 'normal') {
    throw new WorkError('backlog items have no assignee or priority; use status todo to put the task on the board');
  }
}

export interface Assignee { id: string; name: string }
/** Turn an agent's name into its ID, and refuse one nobody will ever pick up. */
export function resolveAssignee(input: Input, agents: Assignee[]): Input {
  const wanted = text(input, 'assigned_to');
  if (!wanted || agents.some(a => a.id === wanted)) return input;
  const ids = [...new Set(agents.filter(a => a.name.toLowerCase() === wanted.toLowerCase()).map(a => a.id))];
  if (ids.length === 1) return { ...input, assigned_to: ids[0] };
  throw new WorkError(`unknown agent "${wanted.slice(0, 60)}"; use one of: ${[...new Set(agents.map(a => a.id))].slice(0, 20).join(', ')}`);
}

/** Open work first come, first listed. Backlog items already moved to the board are represented by their task. */
export async function agentList(db: Store, filter: Input = {}, mine: readonly string[] = []): Promise<WorkItem[]> {
  const status = oneOf(filter, 'status', AGENT_STATUSES, '');
  const [tasks, backlog] = await Promise.all([listTasks(db), load(db, BACKLOG_INDEX_KEY, itemKey)]);
  const ideas = backlog.filter(item => item.status === 'backlog');
  // An item moved back to the backlog keeps its task; list it once, as the backlog item.
  const parked = new Set(ideas.map(item => item.task_id));
  return [...tasks.filter(task => !parked.has(task.id)), ...ideas]
    .filter(item => status ? item.status === status : item.status !== 'done')
    .filter(item => !filter.mine || mine.includes(item.assigned_to))
    .slice(0, 100);
}

export async function agentCreate(db: Store, input: Input, self: string): Promise<WorkItem> {
  if (oneOf(input, 'status', AGENT_STATUSES, 'todo') === 'backlog') {
    backlogOnly(input);
    await checkRoom(db, BACKLOG_INDEX_KEY);
    return createBacklogItem(db, { title: input.title, description: input.description }, self);
  }
  await checkRoom(db, TASK_INDEX_KEY);
  return createTask(db, input, self);
}

// ponytail: last write wins, so two agents can take the same task at once. Add a compare-and-set claim if that happens.
export async function agentUpdate(db: Store, rawId: unknown, input: Input, self: string): Promise<WorkItem> {
  const id = typeof rawId === 'string' && /^[\w-]{1,100}$/.test(rawId) ? rawId : '';
  if (!id) throw new WorkError('id is required');
  if (await db.exists(taskKey(id))) return updateTask(db, id, input, self);
  // The backlog index and sentinel share the item prefix, so check membership, not just the key.
  if (!(await db.zrange(BACKLOG_INDEX_KEY, 0, -1)).includes(id)) throw new WorkError('not found', 404);
  const item = await db.hgetall(itemKey(id));
  // Without a status, keep the item where it is: an item already on the board must not return to the backlog.
  const status = oneOf(input, 'status', AGENT_STATUSES, item.status);
  const updated_at = new Date().toISOString();
  if (status === 'todo' || status === 'doing') {
    await checkRoom(db, TASK_INDEX_KEY);
    return promoteBacklogItem(db, id, { ...input, status }, self);
  }
  backlogOnly(input);
  const updates: Record<string, string> = { updated_at, updated_by: self };
  if (input.title !== undefined) updates.title = title(input);
  if (input.description !== undefined) updates.description = text(input, 'description');
  await db.hset(itemKey(id), updates);
  if (status === 'backlog' || status === 'done') await moveBacklogItem(db, id, status, self);
  return { ...item, ...updates, status, id };
}
