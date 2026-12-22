import test from 'node:test';
import assert from 'node:assert/strict';
import { agentPrompt } from '../lib/agent-prompt.ts';
import { validateAgent } from '../lib/connectors/ingest.ts';

const base = { origin: 'https://dash.example', token: 'KEY123', id: 'my-agent', name: 'My "best" agent' };

test('the setup prompt is self-contained and its sample report is accepted by ingest', () => {
  const prompt = agentPrompt({ ...base, accepts: ['agents', 'activity', 'approvals'] });
  assert.equal(prompt.split('KEY123').length, 2, 'the key appears exactly once');
  assert.match(prompt, /https:\/\/dash\.example\/mcp/);
  const sample = prompt.split('\n').map(l => l.trim()).find(l => l.startsWith('{"externalId"'));
  const result = validateAgent(JSON.parse(sample));
  assert.ok(result.ok);
  assert.equal(result.value.externalId, 'my-agent');
  assert.equal(result.value.name, 'My "best" agent');
});

test('the setup prompt only asks for what the key accepts', () => {
  const prompt = agentPrompt({ ...base, accepts: ['activity'] });
  assert.doesNotMatch(prompt, /api\/ingest\/agents|request_approval/);
  assert.match(prompt, /^4\. Tell me/m);
});
