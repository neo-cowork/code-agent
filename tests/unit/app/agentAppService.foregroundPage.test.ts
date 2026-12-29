// The desktop message entry: the page read must not depend on whether the
// per-turn signals were available.
import { afterEach, expect, it, vi } from 'vitest';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import * as turnSignals from '../../../src/host/model/jevTurnSignals';
import { getTextForegroundToolNames } from '../../../src/host/tools/protocolRegistry';
import { CHAT_QUESTIONS } from '../../../src/shared/constants/jevTurnQuestions';

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ id: 'page-session', workingDirectory: '/tmp' }),
    getMessages: async () => [],
    updateSession: async () => undefined,
  }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getSessionForkWorkspaceScope: () => null }),
}));
vi.mock('../../../src/host/services/roleAssets/rolePackInstallService', () => ({
  consumeFirstRunStrict: async () => false,
}));

afterEach(() => vi.restoreAllMocks());

it.each([
  ['absent', {}],
  ['present', Object.fromEntries(Object.keys(CHAT_QUESTIONS).map(key => [key, false]))],
  ['positive', { newTopic: true }],
])('sendMessage offers web_fetch when turn signals are %s', async (_label, signals) => {
  const content = '看看 https://example.com 的标题是什么';
  const read = vi.spyOn(turnSignals, 'readTurnSignals').mockResolvedValue(signals);
  const startTask = vi.fn();
  const manager = {
    startTask,
    getOrCreateCurrentOrchestrator: () => ({ getWorkingDirectory: () => '/tmp', setWorkingDirectory: vi.fn() }),
  };
  const service = new AgentAppServiceImpl(() => manager as never, () => null, () => 'page-session', vi.fn());
  await service.sendMessage({ sessionId: 'page-session', content });
  expect(read).toHaveBeenCalledWith('user', content, CHAT_QUESTIONS, undefined, undefined);
  const options = startTask.mock.calls.at(-1)![3];
  expect(options.foregroundToolFace).toBe(true);
  expect(options.allowedToolNames).toEqual([...getTextForegroundToolNames(), 'web_fetch']);
  expect(options.turnSystemContext.join(' ')).toContain('call it once with the exact supplied URL');
});
