// Adapted from pi-plan-limits, Copyright (c) 2026 Bishal Roy (MIT); see ../LICENSE-pi-plan-limits.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fetchJson, firstCredential, identity, iso, jsonFile, jwt, jwtExpiry, num, object, pct, piCredential, text } from '../support.mjs';

const NAMES = { plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', free: 'Free', edu: 'Edu' };

function window(raw, key, fallback, now, name) {
  const used = num(raw?.used_percent) ?? num(raw?.usedPercent);
  if (used === undefined) return;
  const seconds = num(raw.limit_window_seconds) ?? num(raw.limitWindowSeconds);
  const h = seconds / 3600;
  const label = seconds > 0 ? (h < 24 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`) : fallback;
  const after = num(raw.reset_after_seconds) ?? num(raw.resetAfterSeconds);
  const resetsAt = iso(raw.reset_at ?? raw.resetAt) ?? (after === undefined ? undefined : iso(new Date(now + after * 1000).toJSON()));
  return name
    ? { key, label: `${label} ${name}`.slice(0, 30), usedPct: pct(used), resetsAt, detail: true }
    : { key, label, usedPct: pct(used), resetsAt };
}

export function parseUsage(body, now = Date.now()) {
  const windows = new Map();
  const add = (raw, prefix, name) => {
    for (const [snake, camel, fallback, slot] of [['primary_window', 'primaryWindow', '5h', 'primary'], ['secondary_window', 'secondaryWindow', '7d', 'secondary']]) {
      const w = window(raw?.[snake] ?? raw?.[camel], prefix + slot, fallback, now, name);
      if (w) windows.set(w.key, w);
    }
  };
  add(object(body?.rate_limit) ?? object(body?.rateLimit), '');
  for (const extra of Array.isArray(body?.additional_rate_limits) ? body.additional_rate_limits : []) {
    if (!object(extra)) continue;
    const feature = text(extra.metered_feature);
    const name = text(extra.limit_name) ?? feature ?? 'model';
    const key = createHash('sha256').update(feature ?? name).digest('hex').slice(0, 16);
    add(object(extra.rate_limit) ?? extra, `model_${key}_`, name);
  }
  if (!windows.size) throw new Error('invalid usage response');
  const plan = text(body?.plan_type) ?? text(body?.planType);
  return { account: identity(body), plan: plan && (Object.hasOwn(NAMES, plan.toLowerCase()) ? NAMES[plan.toLowerCase()] : plan), windows: [...windows.values()].slice(0, 12) };
}

function login(token, accountId, expiresAt) {
  const auth = object(jwt(token ?? '')?.['https://api.openai.com/auth']);
  const id = text(accountId) ?? text(auth?.chatgpt_account_id);
  if (token && id) return { token, id, expiresAt: jwtExpiry(token) ?? expiresAt };
}

export const credentials = () => firstCredential([
  async () => {
    const tokens = object((await jsonFile(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json')))?.tokens);
    return login(text(tokens?.access_token), tokens?.account_id);
  },
  async () => {
    const pi = await piCredential('openai-codex');
    if (pi?.type === 'oauth') return login(text(pi.access), pi.accountId, num(pi.expires));
  },
]);

export async function usage({ token, id }) {
  return parseUsage(await fetchJson('https://chatgpt.com/backend-api/wham/usage', {
    headers: { Authorization: `Bearer ${token}`, 'ChatGPT-Account-Id': id, Accept: 'application/json', 'User-Agent': 'gremlyte-limits' },
  }));
}
