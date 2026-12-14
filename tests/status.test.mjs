import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStatus, STATUS } from '../lib/status.ts';

test('normalizeStatus maps every source vocabulary', () => {
  const cases = { RUNNING: 'running', active: 'running', IDLE: 'idle', WAITING: 'pending', PENDING_APPROVAL: 'pending',
    ERROR: 'error', failed: 'error', STALE: 'unknown', UNKNOWN: 'unknown', PAUSED: 'paused', 'in progress': 'running',
    completed: 'done', ok: 'done', '': 'unknown', bogus: 'unknown', constructor: 'unknown' };
  for (const [input, want] of Object.entries(cases)) assert.equal(normalizeStatus(input), want, input);
  assert.equal(normalizeStatus(undefined), 'unknown');
  assert.equal(STATUS.done.glyph, '✓');
});
