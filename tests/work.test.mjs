import test from 'node:test';
import assert from 'node:assert/strict';
import { agentCreate, agentList, agentUpdate, createBacklogItem, createTask, MAX_AGENT_ITEMS, moveBacklogItem, promoteBacklogItem, resolveAssignee, TASK_INDEX_KEY, updateTask, WorkError } from '../lib/work.ts';
import { ingestTokenAllowed } from '../lib/auth.ts';
import { ingest } from '../lib/connectors/builtin/ingest.ts';

function fakeRedis() {
  const hashes = new Map(), sets = new Map();
  const sorted = k => [...(sets.get(k) ?? new Map())].sort((a, b) => a[1] - b[1]);
  return {
    hset: async (k, v) => { hashes.set(k, { ...hashes.get(k), ...v }); },
    hgetall: async k => ({ ...hashes.get(k) }),
    exists: async k => Number(hashes.has(k) || sets.has(k)),
    zadd: async (k, score, id) => { if (!sets.has(k)) sets.set(k, new Map()); sets.get(k).set(id, score); },
    zcard: async k => sets.get(k)?.size ?? 0,
    zrange: async k => sorted(k).map(([id]) => id),
    zrevrange: async k => { const last = sorted(k).at(-1); return last ? [last[0], String(last[1])] : []; },
  };
}
const rejects = (promise, status) => assert.rejects(promise, e => e instanceof WorkError && e.status === status);

test('an agent can add, find, start and finish a task', async () => {
  const db = fakeRedis();
  const task = await agentCreate(db, { title: ' Fix it ', assigned_to: 'claude-code' }, 'pi');
  assert.deepEqual([task.title, task.status, task.created_by], ['Fix it', 'todo', 'pi']);
  await createTask(db, { title: 'Someone else' });
  assert.deepEqual((await agentList(db, { mine: true }, ['claude-code'])).map(t => t.id), [task.id]);
  assert.equal((await agentUpdate(db, task.id, { status: 'doing' }, 'claude-code')).status, 'doing');
  await agentUpdate(db, task.id, { status: 'done' }, 'claude-code');
  assert.equal((await agentList(db)).length, 1, 'done work is left out by default');
  assert.equal((await agentList(db, { status: 'done' })).length, 1);
});

test('moving a backlog item to the board makes one task and only once', async () => {
  const db = fakeRedis();
  const idea = await agentCreate(db, { title: 'Idea', status: 'backlog' }, 'pi');
  const task = await agentUpdate(db, idea.id, { status: 'doing' }, 'pi');
  assert.notEqual(task.id, idea.id);
  assert.deepEqual((await agentList(db)).map(t => [t.id, t.status]), [[task.id, 'doing']]);
  await rejects(agentUpdate(db, idea.id, { status: 'todo' }, 'pi'), 409);
  await rejects(promoteBacklogItem(db, idea.id), 409); // the dashboard button, from a stale page
  // Editing only the title must not send it back to the backlog.
  assert.equal((await agentUpdate(db, idea.id, { title: 'Renamed' }, 'pi')).status, 'in-progress');
  await rejects(agentUpdate(db, idea.id, { status: 'todo' }, 'pi'), 409);
});

test('a backlog item and its task stay in step, whoever moves them', async () => {
  const db = fakeRedis();
  const { id } = await createBacklogItem(db, { title: 'Idea' });
  const task = await promoteBacklogItem(db, id);
  const both = async () => [(await db.hgetall(`backlog:${id}`)).status, (await db.hgetall(`task:${task.id}`)).status];
  assert.deepEqual(await both(), ['in-progress', 'todo']);
  await updateTask(db, task.id, { status: 'done' });
  assert.deepEqual(await both(), ['done', 'done'], 'finishing the task finishes the item');
  for (const [status, lane] of [['in-progress', 'doing'], ['backlog', 'todo'], ['done', 'done'], ['backlog', 'todo']]) {
    await moveBacklogItem(db, id, status);
    assert.deepEqual(await both(), [status, lane]);
  }
  assert.deepEqual((await agentList(db)).map(t => t.id), [id], 'a parked task is not listed twice');
  assert.equal((await agentUpdate(db, id, { status: 'doing' }, 'pi')).id, task.id, 'moving again reuses the task');
  await agentUpdate(db, task.id, { status: 'done' }, 'pi');
  assert.deepEqual(await both(), ['done', 'done']);
  await agentUpdate(db, id, { status: 'backlog' }, 'pi');
  assert.deepEqual(await both(), ['backlog', 'todo']);
  assert.deepEqual(await db.zrange(TASK_INDEX_KEY), [task.id]);
});

test('links survive deletions, and items without a task only get one when work starts', async () => {
  const db = fakeRedis();
  const task = await createTask(db, { title: 'x', backlog_id: 'forged' });
  assert.equal(task.backlog_id, undefined);
  await db.hset(`task:${task.id}`, { backlog_id: 'deleted' });
  await updateTask(db, task.id, { status: 'done' });
  assert.equal(await db.exists('backlog:deleted'), 0);
  const { id } = await createBacklogItem(db, { title: 'Idea' });
  await db.hset(`backlog:${id}`, { task_id: 'gone' });
  await moveBacklogItem(db, id, 'done');
  assert.equal(await db.exists('task:gone'), 0);
  await moveBacklogItem(db, id, 'in-progress');
  assert.equal((await db.zrange(TASK_INDEX_KEY)).length, 2);
});

test('bad input is refused and other keys cannot be reached', async () => {
  const db = fakeRedis();
  await agentCreate(db, { title: 'Idea', status: 'backlog' }, 'pi');
  await rejects(agentCreate(db, {}, 'pi'), 400);
  await rejects(agentCreate(db, { title: 'x', status: 'nope' }, 'pi'), 400);
  await rejects(agentUpdate(db, 'index', { title: 'x' }, 'pi'), 404);
  await rejects(agentUpdate(db, 'a:b', { title: 'x' }, 'pi'), 400);
  const task = await agentCreate(db, { title: 'x' }, 'pi');
  await rejects(agentUpdate(db, task.id, { status: 'backlog' }, 'pi'), 400);
  assert.equal(ingestTokenAllowed('GET', '/api/ingest/tasks'), true);
  assert.equal(ingestTokenAllowed('DELETE', '/api/ingest/tasks'), false);
  assert.equal(ingestTokenAllowed('GET', '/api/tasks'), false);
});

test('a task shows which agent changed it, even after a dashboard edit', async () => {
  const db = fakeRedis();
  const task = await createTask(db, { title: 'From a person' });
  await agentUpdate(db, task.id, { description: 'changed', assigned_to: 'claude-code' }, 'pi');
  const after = await updateTask(db, task.id, { status: 'doing' });
  assert.deepEqual([after.created_by, after.updated_by, after.status], ['', 'pi', 'doing']);
});

test('fields that cannot be stored are refused, and a full board stops agents', async () => {
  const db = fakeRedis();
  await rejects(agentCreate(db, { title: 'x', status: 'backlog', assigned_to: 'pi' }, 'pi'), 400);
  const idea = await agentCreate(db, { title: 'x', status: 'backlog', priority: 'normal', assigned_to: '' }, 'pi');
  await rejects(agentUpdate(db, idea.id, { assigned_to: 'pi' }, 'pi'), 400);
  const task = await createTask(db, { title: 'x' });
  await rejects(updateTask(db, task.id, { status: null }), 400);
  for (let i = 1; i < MAX_AGENT_ITEMS; i++) await db.zadd(TASK_INDEX_KEY, i, `t${i}`);
  await rejects(agentCreate(db, { title: 'one too many' }, 'pi'), 429);
  await rejects(agentUpdate(db, idea.id, { status: 'todo' }, 'pi'), 429);
  assert.ok(await createTask(db, { title: 'people still can' }));
});

test('a group set in Settings wins; otherwise the reported team or a shared default is used', async () => {
  const team = async (cfg, reported) => {
    const ctx = { store: { agents: async () => [{ team: reported ?? 'a' }] } };
    return (await ingest({ id: 'a', name: 'A', kind: 'ingest', origin: 'ui', ...cfg }, ctx).capabilities.agents.list())[0].team;
  };
  assert.equal(await team({ team: 'Coding' }, 'Other'), 'Coding');
  assert.equal(await team({}, 'Other'), 'Other');
  assert.equal(await team({}), 'Ungrouped');
  assert.equal(await team({ team: 'A' }, 'Other'), 'Other', 'older rows stored the source name as the team');
});

test('an assignee can be named, but must exist', () => {
  const agents = [{ id: 'worker', name: 'Worker Bee' }, { id: 'a', name: 'Twin' }, { id: 'b', name: 'Twin' }];
  const to = assigned_to => resolveAssignee({ title: 'x', assigned_to }, agents).assigned_to;
  assert.equal(to('worker'), 'worker');
  assert.equal(to('worker bee'), 'worker');
  assert.equal(to(''), '');
  for (const bad of ['nope', 'Twin']) assert.throws(() => to(bad), WorkError);
});
