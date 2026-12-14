import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceIndex } from '../lib/infra-selection.ts';

test('infra selection follows the service ID after insertion, reordering, or a rename', () => {
  const cache = { id: 'builtin:redis', name: 'Redis', ok: true, ms: 2 };
  const check = { id: 'managed:fixture-id', name: 'API', ok: true, ms: 10 };
  const original = [cache, check];
  const selectedId = original[1].id;
  const refreshed = [{ ...check, name: 'Ingest API', ok: false }, { id: 'config:api', name: 'API', ok: true, ms: 5 }, cache];
  assert.equal(serviceIndex(original, selectedId), 1);
  assert.equal(refreshed[serviceIndex(refreshed, selectedId)].name, 'Ingest API');
  assert.equal(serviceIndex(refreshed.slice(1), selectedId), -1);
});
