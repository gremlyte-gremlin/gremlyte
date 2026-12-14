// Adapted from pi-plan-limits, Copyright (c) 2026 Bishal Roy (MIT); see ../LICENSE-pi-plan-limits.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fetchJson, firstCredential, identity, iso, jsonFile, keychain, num, object, pct, piCredential, text } from '../support.mjs';

const LABELS = { five_hour: '5h', seven_day: '7d' };

export function parseUsage(body) {
  const windows = Object.entries(object(body) ?? {}).flatMap(([key, raw]) => {
    const m = /^(five_hour|seven_day)(?:_([a-z0-9_]+))?$/.exec(key);
    const used = num(raw?.utilization_precise) ?? num(raw?.utilization);
    if (!m || key.length > 60 || used === undefined) return [];
    const suffix = m[2]?.split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
    return [{ key, label: [LABELS[m[1]], suffix].filter(Boolean).join(' ').slice(0, 30), usedPct: pct(used), resetsAt: iso(raw.resets_at), ...(suffix && { detail: true }) }];
  });
  const rank = w => w.key === 'five_hour' ? 0 : w.key === 'seven_day' ? 1 : 2;
  if (!windows.length) throw new Error('invalid usage response');
  return { account: identity(body), windows: windows.sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key)).slice(0, 12) };
}

function claudeLogin(body) {
  const t = object(body?.claudeAiOauth);
  const base = text(t?.subscriptionType);
  const multiplier = /(\d+x)\b/i.exec(text(t?.rateLimitTier) ?? '')?.[1];
  const plan = base && [base.charAt(0).toUpperCase() + base.slice(1), multiplier?.toLowerCase()].filter(Boolean).join(' ');
  return { token: text(t?.accessToken), expiresAt: num(t?.expiresAt), plan };
}

export const credentials = () => firstCredential([
  () => ({ token: text(process.env.CLAUDE_CODE_OAUTH_TOKEN) }),
  async () => claudeLogin(await jsonFile(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), '.credentials.json'))),
  async () => {
    const raw = await keychain('Claude Code-credentials');
    if (!raw) return;
    try { return claudeLogin(JSON.parse(raw)); } catch { return undefined; }
  },
  async () => {
    const pi = await piCredential('anthropic');
    const token = text(pi?.access);
    if (pi?.type === 'oauth' && token?.startsWith('sk-ant-oat')) return { token, expiresAt: num(pi.expires) };
  },
]);

export async function usage({ token, plan }) {
  const body = await fetchJson('https://api.anthropic.com/api/oauth/usage', {
    headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json', 'User-Agent': 'gremlyte-limits' },
  });
  return { ...parseUsage(body), plan };
}
