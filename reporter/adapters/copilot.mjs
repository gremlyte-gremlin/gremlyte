// Adapted from pi-plan-limits, Copyright (c) 2026 Bishal Roy (MIT); see ../LICENSE-pi-plan-limits.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fetchJson, identity, iso, jsonFile, num, object, pct, piCredential, text } from '../support.mjs';

const LABELS = { premium_interactions: 'credits', chat: 'chat', completions: 'completions' };
const NAMES = { free: 'Free', individual: 'Pro', individual_pro: 'Pro+', business: 'Business', enterprise: 'Enterprise' };
const label = key => (Object.hasOwn(LABELS, key) ? LABELS[key] : key.replace(/_/g, ' ')).slice(0, 30);
const validKey = key => /^[a-z0-9_]{1,60}$/.test(key);

function lane(q, key) {
  const total = num(q.entitlement);
  if (q.unlimited === true || q.has_quota === false || (total !== undefined && total <= 0)) return;
  const credits = num(q.credits_used);
  if (key === 'premium_interactions' && total !== undefined && credits !== undefined && credits >= 0) {
    return { usedPct: pct(credits / total * 100), quantity: { used: credits, total, unit: 'credits' } };
  }
  const remainingPct = num(q.percent_remaining);
  if (remainingPct !== undefined) return { usedPct: pct(100 - remainingPct) };
  const remaining = num(q.remaining) ?? num(q.quota_remaining);
  if (remaining !== undefined && total !== undefined) return { usedPct: pct((1 - remaining / total) * 100) };
}

export function parseUsage(body) {
  if (!object(body) || (!object(body.quota_snapshots) && !object(body.monthly_quotas) && !text(body.copilot_plan))) {
    throw new Error('invalid usage response');
  }
  const resetsAt = iso(body.quota_reset_date_utc) ?? iso(body.quota_reset_date);
  const found = new Map();
  const snapshots = object(body.quota_snapshots) ?? {};
  for (const [key, q] of Object.entries(snapshots)) {
    if (!validKey(key) || !object(q)) continue;
    const data = lane(q, key);
    if (data) found.set(key, { key, label: label(key), ...data, resetsAt: iso(q.quota_reset_at) ?? resetsAt });
  }
  for (const [key, allowance] of Object.entries(object(body.monthly_quotas) ?? {})) {
    const total = num(allowance);
    const remaining = num(object(body.limited_user_quotas)?.[key]);
    if (!validKey(key) || found.has(key) || snapshots[key]?.unlimited === true || snapshots[key]?.has_quota === false || !(total > 0) || remaining === undefined) continue;
    found.set(key, { key, label: label(key), usedPct: pct((1 - remaining / total) * 100), resetsAt: iso(body.limited_user_reset_date) ?? resetsAt });
  }
  const premium = found.get('premium_interactions');
  const windows = premium
    ? [premium, ...[...found.values()].filter(w => w !== premium).map(w => ({ ...w, detail: true }))]
    : [...found.values()];
  const raw = text(body.access_type_sku)?.toLowerCase().startsWith('free_limited') ? 'free' : text(body.copilot_plan);
  const plan = raw && (Object.hasOwn(NAMES, raw.toLowerCase()) ? NAMES[raw.toLowerCase()] : raw);
  return { account: identity(body), plan, windows: windows.slice(0, 12) };
}

export const isGitHubToken = token => typeof token === 'string' && /^(?:gh[oup]_|github_pat_)[A-Za-z0-9_]+$/.test(token);

function configToken(body) {
  for (const [host, entry] of Object.entries(body ?? {})) {
    if (host !== 'github.com' && !host.startsWith('github.com:')) continue;
    const token = text(entry?.oauth_token);
    if (isGitHubToken(token)) return token;
  }
}

export async function credentials() {
  const env = text(process.env.COPILOT_GITHUB_TOKEN);
  if (isGitHubToken(env)) return { token: env };
  const dirs = [join(homedir(), '.config')];
  if (process.env.XDG_CONFIG_HOME) dirs.push(process.env.XDG_CONFIG_HOME);
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) dirs.push(process.env.LOCALAPPDATA);
  for (const dir of new Set(dirs)) {
    const token = configToken(await jsonFile(join(dir, 'github-copilot', 'apps.json')));
    if (token) return { token };
  }
  // Pi's refresh field holds the GitHub OAuth credential, not a Copilot session token.
  const pi = await piCredential('github-copilot');
  const token = text(pi?.refresh);
  if (pi?.type === 'oauth' && !pi.enterpriseUrl && isGitHubToken(token)) return { token };
}

export async function usage({ token }) {
  if (!isGitHubToken(token)) throw new Error('invalid GitHub credential');
  return parseUsage(await fetchJson('https://api.github.com/copilot_internal/user', {
    headers: {
      Authorization: `token ${token}`, Accept: 'application/json', 'User-Agent': 'GitHubCopilotChat/0.35.0',
      'Editor-Version': 'vscode/1.107.0', 'Editor-Plugin-Version': 'copilot-chat/0.35.0', 'X-Github-Api-Version': '2025-04-01',
    },
  }));
}
