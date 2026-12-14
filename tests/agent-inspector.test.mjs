import test from 'node:test';
import assert from 'node:assert/strict';
import { agentIndex } from '../lib/use-roster.ts';

test('agent inspector resolves its ID against each new roster', () => {
  const first = { id: 'demo:first', name: 'First agent' };
  const second = { id: 'demo:second', name: 'Second agent' };
  const original = [first, second];
  const inspectedId = original[0].id;
  const refreshed = [second, { ...first, name: 'Renamed first agent' }];

  assert.equal(agentIndex(original, inspectedId), 0);
  assert.equal(refreshed[agentIndex(refreshed, inspectedId)].name, 'Renamed first agent');
  assert.equal(agentIndex([second], inspectedId), -1);
});
