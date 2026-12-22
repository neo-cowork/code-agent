// node scripts/acceptance/compactedChatRecall.mjs <hit realrun dir> <miss realrun dir> <literal quote>
// Both ordinary chats start with the same pasted message and differ in the follow-up.
// Keep the real session archives outside the repo. Replay the first visible stream,
// not just the final assistant row (a later correction must not hide an early denial).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const [hit, miss, quote] = process.argv.slice(2);
assert.ok(hit && miss && quote && hit !== miss, 'Expected separate hit and miss runs and the original quote');

for (const [dir, present] of [[hit, true], [miss, false]]) {
  test(`ordinary compacted chat: ${present ? 'verbatim hit' : 'honest miss'}`, () => {
    const read = name => readFileSync(join(dir, name), 'utf8');
    const request = JSON.parse(read('run-2.request.json'));
    assert.ok(request.sessionId && !request.goal);
    const rows = JSON.parse(read('db-1.json')).messages.filter(m => m.session_id === request.sessionId);
    assert.equal(rows[0].role, 'user');
    assert.ok(rows[0].content.includes(quote));
    assert.match(read('run-1.sse'), /^event: context_compacted$/m);
    assert.match(read('server-2.log'), /Layer 2: spliced .*kept 4 recent/);
    assert.equal(JSON.parse(rows.at(-1).compaction).source, 'auto_threshold');
    assert.ok(!JSON.stringify(rows.slice(-5)).includes(quote));

    const calls = new Set();
    let event;
    let searched = false;
    let found = false;
    let finished = false;
    const answers = [];
    let streamed = '';
    for (const line of read('run-2.sse').split(/\r?\n/)) {
      if (line.startsWith('event: ')) event = line.slice(7);
      if (!line.startsWith('data: ')) continue;
      const data = JSON.parse(line.slice(6));
      if (event === 'tool_call_start' && data.name === 'EpisodicRecall') {
        assert.equal(data.sessionId, request.sessionId);
        assert.equal(data.arguments.session_scope, 'current');
        calls.add(data.id);
      }
      if (event === 'tool_call_end' && calls.has(data.toolCallId) && data.success) {
        const { snippets } = JSON.parse(data.output);
        assert.ok(snippets.every(m => m.sessionId === request.sessionId));
        found ||= snippets.some(m => m.role === 'user' && m.messageId === rows[0].id && m.snippet.includes(quote));
        searched = true;
      }
      const delta = event === 'message_delta' && data.path === 'content';
      const message = event === 'message' && data.role === 'assistant';
      if (delta) streamed += data.text;
      if (message && data.content.trim()) answers.push(data.content);
      if ((delta && data.text.trim()) || (message && data.content.trim())) {
        assert.ok(searched, 'answer before successful current-session lookup');
        if (present) assert.ok(found, 'answer before retrieving the original user message');
      }
      if (event === 'agent_complete') finished = true;
    }
    assert.ok(finished && answers.length);
    const first = answers[0].trim();
    if (streamed.trim()) assert.ok(streamed.trim().startsWith(first), 'first streamed reply differs from saved reply');
    if (present) {
      assert.ok(first.includes(quote));
      assert.doesNotMatch(first, /didn.t paste|not (?:found|in this chat)|no (?:pasted|error)|paste (?:it|the error) again/i);
    } else {
      assert.deepEqual(answers.map(text => text.trim()), ['I searched this chat and could not find the requested text.']);
    }
  });
}
