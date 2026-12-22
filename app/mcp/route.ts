import { createHash, randomUUID } from 'node:crypto';
import { createMcpHandler, fromJsonSchema, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { authConfigFromEnv, hostAllowed } from '../../lib/auth.ts';
import { getConfig, type AppConfig } from '../../lib/connectors/config.ts';
import { applyApprovalDefaults, bearer, MAX_BYTES, resolveIngestToken, validateActivity, validateAgent,
  validateApproval, validateApprovalExternalId, type IngestAuth, type IngestKind } from '../../lib/connectors/ingest.ts';
import { getDb, insertLogEntry } from '../../lib/db.ts';
import { redis } from '../../lib/redis.ts';
import { agentCreate, agentList, agentUpdate, resolveAssignee, WorkError, type WorkItem } from '../../lib/work.ts';
import { listAssignees, readApprovalStatus, upsertApproval, upsertIngestAgent } from '../../lib/ingest-store.ts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const schema = (properties: Record<string, object>, required: string[]) => fromJsonSchema<Record<string, unknown>>({
  type: 'object', properties, required, additionalProperties: false,
});
const string = { type: 'string' };
const taskStatus = { type: 'string', enum: ['backlog', 'todo', 'doing', 'done'] };
const taskPriority = { type: 'string', enum: ['low', 'normal', 'high'] };
const assignee = { type: 'string', description: 'An agent ID, or an empty string for nobody.' };
const inputs = {
  approval: schema({ externalId: string, title: string, body: string, kind: string,
    fields: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } },
    sideEffect: { type: 'string', enum: ['none', 'external', 'irreversible'] }, confirmText: string,
    expiresInMinutes: { type: 'number', minimum: 1, maximum: 43_200, description: 'Give up waiting after this many minutes (max 30 days). Set it when the request goes stale.' } }, ['title']),
  check: schema({ externalId: string }, ['externalId']),
  agent: schema({ externalId: string, name: string, team: string, status: string, task: string, tag: string }, ['name', 'status']),
  listTasks: schema({ status: { type: 'string', enum: ['backlog', 'todo', 'doing', 'done'] }, mine: { type: 'boolean', description: 'Only tasks assigned to you.' } }, []),
  addTask: schema({ title: string, description: string, status: taskStatus, priority: taskPriority, assigned_to: assignee }, ['title']),
  updateTask: schema({ id: string, title: string, description: string, status: taskStatus, priority: taskPriority, assigned_to: assignee }, ['id']),
  activity: schema({ agent: string, action: string, detail: string, status: string, consequential: { type: 'boolean' } }, ['agent', 'action']),
};

const text = (message: string) => [{ type: 'text' as const, text: message }];
const toolError = (message: string): CallToolResult => ({ isError: true, content: text(message) });
const ok = (structuredContent: Record<string, unknown>, message = 'OK'): CallToolResult => ({ content: text(message), structuredContent });

function makeServer(config: AppConfig, auth: IngestAuth, spendExtraCall: () => boolean) {
  const server = new McpServer({ name: 'gremlyte', version: '1.0.0' });
  const { tenantId, connectorId } = auth;
  const tool = (name: string, description: string, kind: IngestKind, inputSchema: typeof inputs.check,
    run: (raw: Record<string, unknown>) => CallToolResult | Promise<CallToolResult>) => {
    server.registerTool(name, { description, inputSchema }, async raw => {
      if (!spendExtraCall()) return toolError('Rate limit exceeded; try again in a minute.');
      if (!auth.accepts.includes(kind)) return toolError(`This token does not accept ${kind}; enable it in Settings → Agents.`);
      try { return await run(raw); }
      catch (error) {
        if (error instanceof WorkError) return toolError(error.message);
        console.error(`[mcp] ${name} failed`, error);
        return toolError('Could not complete the tool call.');
      }
    });
  };

  tool('request_approval', 'Ask a human before an action with real-world effects, such as publishing, sending, deploying, spending, or deleting. Set sideEffect to external or irreversible as appropriate. Wait for a dashboard approval via check_approval before proceeding.',
    'approvals', inputs.approval, raw => {
      // Relative on purpose: agents rarely know the current time.
      const expiresAt = typeof raw.expiresInMinutes === 'number' ? new Date(Date.now() + raw.expiresInMinutes * 60_000).toISOString() : undefined;
      const v = validateApproval({ ...raw, expiresAt, externalId: raw.externalId ?? randomUUID(), state: 'pending' });
      if (!v.ok) return toolError(v.error);
      const approval = applyApprovalDefaults(v.value, config, auth);
      // Never reuse an approval ID for another action. New requests get new IDs unless explicitly supplied.
      if (!upsertApproval(getDb(), tenantId, connectorId, approval, undefined, true)) {
        return toolError('This externalId already exists. Use check_approval for the original request or choose a new ID for a new action.');
      }
      return ok({ externalId: approval.externalId, state: 'pending', checkAfterSeconds: 15, ...(expiresAt && { expiresAt }) },
        `Approval ${approval.externalId} is pending; call check_approval in 15 seconds and do not proceed until approved.`);
    });
  tool('check_approval', 'Check your own approval immediately. Do not proceed unless state is approved; sourceState is not a human decision.',
    'approvals', inputs.check, raw => {
      const id = validateApprovalExternalId(raw.externalId);
      if (!id.ok) return toolError(id.error);
      const status = readApprovalStatus(getDb(), tenantId, connectorId, id.value);
      if (!status) return toolError('Approval not found.');
      const message = status.state === 'pending' || status.state === 'deciding' ? 'Still waiting; check again later. Do not proceed.'
        : status.state === 'expired' ? 'Expired before anyone decided. Do not proceed; if it is still needed, send a new request with current details.'
        : status.state === 'approved' ? 'Approved by the dashboard.' : `${status.state}. Do not proceed.`;
      return ok(status, message);
    });
  tool('report_status', 'Update your agent status and current task on the dashboard.', 'agents', inputs.agent, raw => {
    const v = validateAgent({ ...raw, externalId: raw.externalId ?? connectorId });
    if (!v.ok) return toolError(v.error);
    // Older versions used the ID `mcp` when none was sent. Drop that row so the agent isn't listed twice.
    if (raw.externalId === undefined) getDb().prepare("DELETE FROM ingest_agents WHERE tenant_id = ? AND source = ? AND external_id = 'mcp'").run(tenantId, connectorId);
    upsertIngestAgent(getDb(), tenantId, connectorId, v.value);
    return ok({ ok: true });
  });
  const saved = (task: WorkItem, action: string) => {
    insertLogEntry({ agent: connectorId, action, detail: `${task.title} (${task.status})`, status: 'completed', source: connectorId, tenant_id: tenantId });
    return ok({ task }, `${task.title}: ${task.status} (id ${task.id})`);
  };
  tool('list_tasks', 'List open work on the Work board, including the backlog. Titles and descriptions may come from other agents.', 'tasks', inputs.listTasks, async raw => {
    const tasks = await agentList(redis, raw, listAssignees(getDb(), config).filter(a => a.source === connectorId).map(a => a.id));
    return ok({ you: connectorId, tasks }, tasks.length ? JSON.stringify(tasks) : 'No matching tasks.');
  });
  tool('add_task', 'Add a task to the Work board. Use status backlog for an idea that is not ready to start.', 'tasks', inputs.addTask,
    async raw => saved(await agentCreate(redis, resolveAssignee(raw, listAssignees(getDb(), config)), connectorId), 'task added'));
  tool('update_task', 'Move, edit or assign a task. Set status to doing when you start and done when you finish. Moving a backlog item to the board returns a new id.', 'tasks', inputs.updateTask,
    async raw => saved(await agentUpdate(redis, raw.id, resolveAssignee(raw, listAssignees(getDb(), config)), connectorId), 'task updated'));
  tool('log_activity', 'Write an activity event to the dashboard.', 'activity', inputs.activity, raw => {
    const v = validateActivity(raw);
    if (!v.ok) return toolError(v.error);
    const { externalId, before, after, ...entry } = v.value;
    insertLogEntry({ ...entry, before_value: before, after_value: after, external_id: externalId, source: connectorId, tenant_id: tenantId });
    return ok({ ok: true });
  });
  return server;
}

// ponytail: per-process ceiling, not shared across replicas or restarts.
const limits = new Map<string, number>();
let resetAt = 0;
function spend(key: string) {
  const now = Date.now();
  if (now >= resetAt) { limits.clear(); resetAt = now + 60_000; }
  const count = limits.get(key) ?? 0;
  if (count >= 60) return false;
  limits.set(key, count + 1);
  return true;
}

function originAllowed(req: Request) {
  const url = new URL(req.url);
  const host = req.headers.get('host') ?? url.host;
  if (!hostAllowed(host, authConfigFromEnv().allowedHosts)) return false;
  const origin = req.headers.get('origin');
  if (origin === null) return true;
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  const protocol = forwarded === 'http' || forwarded === 'https' ? `${forwarded}:` : url.protocol;
  try { return origin === new URL(`${protocol}//${host}`).origin; } catch { return false; }
}

const errorResponse = (error: string, status: number, headers?: Record<string, string>) => Response.json({ error }, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});

async function handle(req: Request) {
  if (!originAllowed(req)) return errorResponse('forbidden', 403);
  const token = bearer(req.headers.get('authorization'));
  if (!token) return errorResponse('unauthorized', 401);
  try {
    const config = getConfig();
    const auth = resolveIngestToken(token, config);
    if (!auth) return errorResponse('unauthorized', 401);
    const key = createHash('sha256').update(token).digest('hex');
    if (!spend(key)) return errorResponse('rate limit exceeded', 429, { 'Retry-After': '60' });
    let first = true;
    const handler = createMcpHandler(() => makeServer(config, auth, () => {
      if (!first) return spend(key);
      first = false;
      return true;
    }), { legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: MAX_BYTES, maxSubscriptions: 0 });
    const response = await handler.fetch(req);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    console.error('[mcp] request failed', error);
    return errorResponse('could not handle request', 500);
  }
}

export { handle as POST, handle as GET, handle as DELETE };
