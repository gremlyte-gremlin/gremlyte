// Paperclip roster connector. Moved from app/api/paperclip/roster. The credential stays pinned to
// the configured baseUrl: ids never come from requests and redirects are refused (ctx.fetch).
// No next/db/redis imports; history is recorded by the hub.
import type { PaperclipConfig } from '../config.ts';
import { ConnectorError, type AgentRow, type Connector, type ConnectorCtx, type ConnectorFactory } from '../types.ts';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CACHE_MS = 30_000;

export interface PcAgent { id: string; name: string; title: string; status: string; lastHeartbeatAt: string | null }
export interface PcTeam { id: string; name: string; href: string; color?: number; agents: PcAgent[] | null }
export interface PcRoster { teams: PcTeam[]; expected: number }
export type PaperclipConnector = Connector & { roster(): Promise<PcRoster> };

const text = (value: unknown, limit: number): string => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function parseAgent(value: unknown, companyId: string): PcAgent | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const id = text(row.id, 36);
  const name = text(row.name, 100);
  const status = text(row.status, 40) || 'unknown';
  if (row.companyId !== companyId || !uuid.test(id) || !name || status.toLowerCase() === 'terminated') return null;
  return {
    id, name, status,
    title: text(row.title, 150) || text(row.role, 150),
    lastHeartbeatAt: typeof row.lastHeartbeatAt === 'string' && Number.isFinite(Date.parse(row.lastHeartbeatAt)) ? row.lastHeartbeatAt : null,
  };
}

export const paperclip: ConnectorFactory<PaperclipConfig> = (cfg, ctx: ConnectorCtx): PaperclipConnector => {
  const base = cfg.baseUrl;
  let cache: { at: number; value: PcRoster } | null = null; // per instance; no request coalescing

  async function get(path: string, token: string): Promise<unknown> {
    const response = await ctx.fetch(`${base}${path}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Paperclip returned ${response.status}`);
    return response.json();
  }

  async function readTeam(id: string, token: string, color?: number): Promise<PcTeam> {
    const path = `/api/companies/${id}`;
    const company = await get(path, token) as { id?: unknown; name?: unknown; issuePrefix?: unknown } | null;
    const name = text(company?.name, 100);
    const prefix = text(company?.issuePrefix, 32);
    if (company?.id !== id || !name || !/^[a-z0-9-]+$/i.test(prefix)) throw new Error('Invalid Paperclip company');
    const team: PcTeam = { id, name, href: `${base}/${prefix}/dashboard`, color, agents: null };
    try {
      const rows = await get(`${path}/agents`, token);
      if (Array.isArray(rows)) team.agents = rows.map(row => parseAgent(row, id)).filter((a): a is PcAgent => a !== null);
    } catch {
      // Keep the team visible as unavailable rather than reporting zero agents.
    }
    return team;
  }

  async function load(): Promise<PcRoster> {
    const companies = [...new Map(cfg.companies.map(c => [c.id.trim().toLowerCase(), c])).values()];
    if (!companies.length) return { teams: [], expected: 0 };
    const tokenFor = (c: (typeof companies)[number]) => (c.token || cfg.token || '').trim();
    if (companies.some(c => !tokenFor(c) || !uuid.test(c.id.trim().toLowerCase()))) {
      throw new ConnectorError('Paperclip roster configuration is incomplete.');
    }
    const results = await Promise.allSettled(companies.map(c => readTeam(c.id.trim().toLowerCase(), tokenFor(c), c.color)));
    const teams = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
    return { teams, expected: companies.length };
  }

  async function roster(): Promise<PcRoster> {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
    const value = await load();
    cache = { at: Date.now(), value };
    return value;
  }

  return {
    id: cfg.id, kind: 'paperclip', roster,
    capabilities: {
      agents: {
        async list() {
          const { teams, expected } = await roster();
          if (expected > 0 && !teams.length) throw new ConnectorError('Could not load any Paperclip company.');
          const warnings: string[] = [];
          if (teams.length < expected) warnings.push('Could not load one or more configured Paperclip teams.');
          const agents: AgentRow[] = [];
          for (const t of teams) {
            if (!t.agents) { warnings.push(`${t.name}: roster unavailable.`); continue; }
            for (const a of t.agents) {
              agents.push({
                id: `${cfg.id}:${t.id}:${a.id}`, source: cfg.id, team: t.name, name: a.name, role: a.title || undefined,
                rawStatus: a.status, lastSignal: a.lastHeartbeatAt ?? undefined, href: t.href,
                tag: a.name.slice(0, 2).toUpperCase(), color: (t.color ?? cfg.color) as AgentRow['color'],
                historyKey: `${cfg.origin === 'ui' ? cfg.id : 'paperclip'}:${t.id}:${a.id}`, // keep the legacy snapshot key
              });
            }
          }
          return warnings.length ? { agents, warnings } : agents;
        },
      },
    },
  };
};
