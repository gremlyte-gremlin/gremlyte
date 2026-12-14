import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

export function setupIngestFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'gremlyte-ingest-test-'));
  const file = join(dir, 'config.yaml');
  const tokens = { own: 'fixture-approvals', other: 'fixture-other', activity: 'fixture-activity', legacy: 'fixture-legacy' };
  Object.assign(process.env, {
    SQLITE_PATH: ':memory:', GREMLYTE_CONFIG: file, DASH_ALLOWED_HOSTS: 'gremlyte.test',
    FIXTURE_OWN_TOKEN: tokens.own, FIXTURE_OTHER_TOKEN: tokens.other, FIXTURE_ACTIVITY_TOKEN: tokens.activity,
    DASH_INGEST_TOKEN: tokens.legacy, DASH_PASSWORD_HASH: '',
  });
  writeFileSync(file, `version: 1
tenant: qa
connectors:
  - id: own
    kind: ingest
    token: \${FIXTURE_OWN_TOKEN}
    accepts: [approvals, agents, activity]
    approvals:
      defaultSideEffect: external
      confirmText: Confirm the test action.
  - id: other
    kind: ingest
    token: \${FIXTURE_OTHER_TOKEN}
    accepts: [approvals]
  - id: activity
    kind: ingest
    token: \${FIXTURE_ACTIVITY_TOKEN}
    accepts: [activity]
`);
  after(() => rmSync(dir, { recursive: true, force: true }));
  return { tokens, origin: 'https://gremlyte.test' };
}
