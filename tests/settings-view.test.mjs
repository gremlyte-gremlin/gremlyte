import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsHref } from '../lib/settings-view.ts';

test('Settings fallback links keep the section and encode row names as data', () => {
  const url = new URL(settingsHref('infra', { row: 'Example & tab=users', mode: 'edit', token: 'not allowed' }), 'https://example.test');
  assert.equal(url.pathname, '/settings');
  assert.deepEqual(Object.fromEntries(url.searchParams), { tab: 'infra', row: 'Example & tab=users', mode: 'edit' });
});

test('Setup shares the source picker without leaving the setup route', () => {
  assert.equal(settingsHref('sources', { mode: 'add', kind: 'ingest' }, true), '/setup/sources?mode=add&kind=ingest');
});
