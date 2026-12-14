// Adapted from pi-plan-limits, Copyright (c) 2026 Bishal Roy (MIT); see ../LICENSE-pi-plan-limits.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fetchJson, firstCredential, HttpError, identity, iso, jwtExpiry, keychain, num, object, pct, text } from '../support.mjs';

const BACKEND = 'https://api2.cursor.sh';
const PERIODS = { INCLUDED_USAGE_PERIOD_DAILY: 'day', INCLUDED_USAGE_PERIOD_WEEKLY: 'wk', INCLUDED_USAGE_PERIOD_MONTHLY: 'mo' };

export function parseUsage(body, planBody) {
  const pu = object(body?.planUsage);
  const info = object(planBody?.planInfo);
  const period = text(info?.includedUsagePeriod) ?? text(planBody?.includedUsagePeriod);
  const label = period && Object.hasOwn(PERIODS, period) ? PERIODS[period] : 'cycle';
  const resetsAt = iso(info?.includedUsageResetsAt) ?? iso(body?.billingCycleEnd ?? info?.billingCycleEnd);
  const limit = num(pu?.limit);
  const included = num(pu?.includedSpend) ?? num(pu?.totalSpend);
  const total = num(pu?.totalPercentUsed) ?? (limit > 0 && included !== undefined ? included / limit * 100 : undefined);
  if (!pu && !resetsAt && typeof body?.enabled !== 'boolean') throw new Error('invalid usage response');
  const windows = total === undefined ? [] : [{ key: 'included', label, usedPct: pct(total), resetsAt }];
  for (const [key, value] of [['auto', pu?.autoPercentUsed], ['api', pu?.apiPercentUsed]]) {
    const used = num(value);
    if (used !== undefined) windows.push({ key: `included_${key}`, label: `${label} ${key}`, usedPct: pct(used), resetsAt, detail: true });
  }
  const spend = object(body?.spendLimitUsage);
  const max = num(spend?.individualLimit) ?? num(spend?.overallLimit);
  const used = num(spend?.individualUsed) ?? num(spend?.overallUsed);
  if (max > 0 && used !== undefined) windows.push({ key: 'on_demand', label: 'on-demand', usedPct: pct(used / max * 100), resetsAt: iso(body?.billingCycleEnd), detail: true });
  return { account: identity(body) ?? identity(planBody), plan: text(info?.planName), windows };
}

async function appToken() {
  const root = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32' ? process.env.APPDATA : join(homedir(), '.config');
  if (!root) return;
  const file = join(root, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try { return text(db.prepare("SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'").get()?.value); }
    finally { db.close(); }
  } catch { return undefined; }
}

const access = token => token && { token, expiresAt: jwtExpiry(token) };

export const credentials = () => firstCredential([
  () => {
    const token = text(process.env.CURSOR_API_KEY);
    if (token && !['pi-cursor-sdk-cursor-api-key-placeholder', 'CURSOR_API_KEY', '$CURSOR_API_KEY', '${CURSOR_API_KEY}'].includes(token)) return { token, apiKey: true };
  },
  async () => access(await keychain('cursor-access-token', 'cursor-user')),
  async () => access(await appToken()),
]);

function rpc(method, token) {
  return fetchJson(`${BACKEND}/aiserver.v1.DashboardService/${method}`, {
    method: 'POST', headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'User-Agent': 'gremlyte-limits',
    }, body: '{}',
  });
}

let exchanged;
export async function usage(cred) {
  let { token } = cred;
  if (cred.apiKey) {
    // API-key authentication, not an OAuth refresh. Never persist the derived token.
    if (exchanged?.key !== token || (jwtExpiry(exchanged.token) ?? 0) <= Date.now()) {
      const body = await fetchJson(`${BACKEND}/auth/exchange_user_api_key`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
      });
      const derived = text(body?.accessToken);
      if (!derived) throw new Error('invalid usage response');
      exchanged = { key: token, token: derived };
    }
    token = exchanged.token;
  }
  const body = await rpc('GetCurrentPeriodUsage', token);
  const plan = await rpc('GetPlanInfo', token).catch(error => {
    if (error instanceof HttpError && error.status === 429) throw error;
    return undefined;
  });
  return parseUsage(body, plan);
}
