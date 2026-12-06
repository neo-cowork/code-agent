// FB-2336：后台任务结束后的隐藏汇报轮，契约要正向告诉模型「确认交付物在不在用 ListDirectory，
// 核对内容用 Read」——只描述这一轮能做什么，不点名工具面以外的工具，也不写「不能/禁用」（ADR-056）。
// 经生产入口 createForegroundWake 取真实下发的 turnSystemContext 与工具面。
// 唤醒失败兜底横幅走动态 import 的真模块会连带真实服务图；这里只拦执行不拦加载，
// 其余 export 保持真实（sessionCommandCenter 等同图模块还指着 settleBackgroundOnTaskComplete）。
vi.mock('../../../src/host/task/backgroundTaskTerminal', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifyForegroundTaskComplete: async () => {},
}));

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionCommandTask } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  createForegroundWake,
  type ForegroundWakeDependencies,
} from '../../../src/host/services/commandCenter/foregroundWake';

const CHECK_HINT = '要确认交付物在不在，直接用 ListDirectory 列出它所在的文件夹；要核对内容，用 Read 打开文件。';

const sendMessage = vi.fn().mockResolvedValue(undefined);
const orchestrator = { isProcessing: vi.fn(() => false), sendMessage };
const manager = {
  getSessionState: vi.fn(() => ({ status: 'idle' })),
  getWaitingQueue: vi.fn((): string[] => []),
  hasActivePrimaryRun: vi.fn(() => false),
  getOrCreateCurrentOrchestrator: vi.fn(() => orchestrator),
  setSessionContext: vi.fn(),
  setWorkingDirectory: vi.fn(),
  on: vi.fn(),
  onRunIdle: vi.fn(),
  emitAgentEventForSession: vi.fn(),
  observeAgentEvents: vi.fn(() => () => {}),
};
const session = {
  id: 'session-a',
  title: '会话',
  modelConfig: { provider: 'openai', model: 'test' },
  type: 'chat' as const,
  workingDirectory: '/tmp/project',
  createdAt: 1,
  updatedAt: 1,
  messages: [{ id: 'user-1', role: 'user' as const, content: '把季度销售.xlsx 做成演示稿，逐字稿整理成纪要', timestamp: 1 }],
  todos: [],
  messageCount: 1,
};

function task(): SessionCommandTask {
  return {
    id: 'task-1',
    sessionId: 'session-a',
    title: '演示稿和纪要',
    shortName: '演示稿和纪要',
    laneKey: 'deck',
    submissionKey: 'task-1',
    prompt: '生成演示稿与会议纪要',
    workspaceScope: {} as SessionCommandTask['workspaceScope'],
    status: 'completed',
    attempt: 1,
    createdAt: 1,
    updatedAt: 2,
    summary: '两份文件已保存到 成品/。',
  };
}

function dependencies(): ForegroundWakeDependencies {
  return {
    getTaskManager: () => manager as unknown as ReturnType<ForegroundWakeDependencies['getTaskManager']>,
    loadSession: vi.fn(async () => session),
    hasQueuedUserInput: vi.fn(() => false),
    isVoiceSession: vi.fn(() => false),
    recordWakeFailureNote: vi.fn(async () => undefined),
    recordWakeDeferredNote: vi.fn(async () => undefined),
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn() },
  };
}

async function wakeRequest(status: 'completed' | 'failed') {
  await createForegroundWake(dependencies())(task(), status);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  const options = sendMessage.mock.calls[0][2] as { turnSystemContext: string[]; allowedToolNames: string[] };
  const contract = options.turnSystemContext.find((block) => block.startsWith('<background_task_hidden_wake>'));
  expect(contract).toBeDefined();
  return { contract: contract!, allowedToolNames: options.allowedToolNames };
}

describe('hidden wake contract · how to check the deliverables', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendMessage.mockResolvedValue(undefined);
  });

  it.each(['completed', 'failed'] as const)('tells the %s wake turn to list the folder with ListDirectory and read content with Read', async (status) => {
    const { contract, allowedToolNames } = await wakeRequest(status);
    expect(contract.split('\n')).toContain(CHECK_HINT);
    // 契约点名的工具都在这一轮的工具面上
    expect(allowedToolNames).toEqual(expect.arrayContaining(['ListDirectory', 'Read']));
  });

  it('never names Bash and states the hint without any cannot/disabled wording (ADR-056)', async () => {
    const { contract, allowedToolNames } = await wakeRequest('completed');
    expect(contract).not.toMatch(/bash/i);
    expect(allowedToolNames).not.toContain('Bash');
    const hint = contract.split('\n').find((line) => line.includes('交付物') && line.includes('ListDirectory'));
    expect(hint).toBe(CHECK_HINT);
    expect(hint).not.toMatch(/不能|无法|不可|禁用|禁止|不允许|没有开放|cannot|disabled|forbidden|not allowed/i);
  });
});
