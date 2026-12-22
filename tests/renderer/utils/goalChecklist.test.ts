import { expect, it } from 'vitest';
import { buildGoalSeedTodos } from '../../../src/shared/utils/goalTodos';
import { buildSessionTaskRecord } from '../../../src/renderer/utils/runWorkbenchProjection';

it.each([
  ['en', 'Goal: Weekly update'],
  ['zh', '任务目标：Weekly update'],
] as const)('keeps the %s objective as the task title during planning', (language, title) => {
  const task = buildSessionTaskRecord({
    sessionId: 'session-1',
    runId: 'turn-1',
    runStatus: 'running',
    todos: buildGoalSeedTodos('Weekly update', language),
  });
  expect(task?.title).toBe(title);
});
