// OpenClaw connector: agent status (Redis hash agent:<key>:state via the injected stateStore,
// fed by the status plugin + redis-agent.sh).
// No next/db/redis imports.
import type { OpenClawConfig } from '../config.ts';
import { ConnectorError, type AgentRow, type Connector, type ConnectorCtx, type ConnectorFactory } from '../types.ts';

export const stateKey = (agentKey: string) => `agent:${agentKey}:state`;

export const openclaw: ConnectorFactory<OpenClawConfig> = (cfg, ctx: ConnectorCtx): Connector => {
  return {
    id: cfg.id, kind: 'openclaw',
    capabilities: {
      agents: {
        async list(): Promise<AgentRow[]> {
          const store = ctx.stateStore;
          if (!store) throw new ConnectorError('no state store available');
          return Promise.all(cfg.agents.map(async (a): Promise<AgentRow> => {
            const id = `${cfg.id}:${a.key}`;
            const row = {
              id, source: cfg.id, team: cfg.team ?? 'OpenClaw', name: a.name, role: a.role,
              href: '/agents?agent=' + encodeURIComponent(id), tag: a.tag, color: cfg.color,
              historyKey: cfg.origin === 'ui' ? id : a.key, // keep the legacy bare agent key
            };
            try {
              const d = await store.get(stateKey(a.key));
              return { ...row, rawStatus: d?.status || d?.state || 'UNKNOWN', task: d?.task || d?.current_task || undefined, lastSignal: d?.last_active || d?.updated_at || undefined };
            } catch {
              return { ...row, rawStatus: 'UNKNOWN' };
            }
          }));
        },
      },
    },
  };
};
