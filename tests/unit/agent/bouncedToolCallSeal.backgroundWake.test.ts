// FB-2336：后台任务结束后的隐藏汇报轮里，越出工具面被拦下的那批调用要带 backgroundWake，
// renderer 才分得清「汇报轮里模型自己多试的一步」和普通前台轮的封口；其余场景一律不带。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { sealBouncedToolCalls } from '../../../src/host/agent/runtime/bouncedToolCallSeal';
import { getConfigService } from '../../../src/host/services/core/configService';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';

vi.mock('../../../src/host/agent/runtime/turnQuality', () => ({ attachTurnQualityMetadata: () => undefined }));
vi.mock('../../../src/host/services/core/configService', () => ({ getConfigService: vi.fn() }));

const ORIGINAL_REQUEST: Message = { id: 'u1', role: 'user', content: '把季度销售.xlsx 做成演示稿，逐字稿整理成纪要', timestamp: 1 };
const WAKE_INPUT: Message = {
  id: 'wake-1', role: 'user', isMeta: true, timestamp: 3,
  content: '后台任务 演示稿和纪要 已完成，结果摘要：两份文件已保存。',
  metadata: { relayedInput: { source: 'background-wake', taskId: 'task-1' } },
};
const DELEGATED_INPUT: Message = {
  id: 'task-in', role: 'user', isMeta: true, timestamp: 2,
  content: '生成演示稿与会议纪要', metadata: { relayedInput: { source: 'delegated-task', taskId: 'task-1' } },
};

async function seal(messages: Message[], kind: 'goal' | 'denied' | 'repair', denied?: Set<string>, runUserPrompt = '') {
  const persisted: Message[] = [];
  let n = 0;
  const contextAssembly = {
    generateId: () => `m${++n}`,
    addAndPersistMessage: vi.fn(async (m: Message) => { persisted.push(m); }),
  } as unknown as ContextAssembly;
  const ctx = {
    onEvent: vi.fn(),
    messages,
    turn: { effortLevel: undefined, currentTurnId: 't1', runUserPrompt },
  } as unknown as RuntimeContext;
  const calls = [
    { id: 'c1', name: 'Bash', arguments: { command: 'ls -la 成品/' } },
    { id: 'c2', name: 'ListDirectory', arguments: { path: '成品' } },
  ] as ToolCall[];
  await sealBouncedToolCalls({ ctx, contextAssembly }, { content: '' } as ModelResponse, calls, kind, denied);
  return persisted.find((m) => m.role === 'tool')!.toolResults!;
}

describe('sealBouncedToolCalls · hidden wake turn marker', () => {
  beforeEach(() => {
    vi.mocked(getConfigService).mockReturnValue({ getSettings: () => ({ ui: { language: 'zh' } }) } as ReturnType<typeof getConfigService>);
  });

  it('marks the off-face call and its batch-skipped sibling in a wake turn, codes unchanged', async () => {
    const results = await seal([ORIGINAL_REQUEST, WAKE_INPUT], 'denied', new Set(['c1']));
    expect(results.map((r) => r.metadata)).toEqual([
      { skipped: true, bounced: true, code: 'TOOL_DISABLED_FOR_RUN', backgroundWake: true },
      { skipped: true, bounced: true, code: 'TOOL_BATCH_SKIPPED', backgroundWake: true },
    ]);
  });

  it.each([
    ['Turn the quarterly sales workbook into a slide deck', 'Reply in English.'],
    [ORIGINAL_REQUEST.content, '用中文回复。'],
  ])('asks for the language of the user, not of the wrapped Chinese wake prompt: %s', async (content, language) => {
    // A live run prompt carries turn context around the wake text.
    const prompt = wrapWithTurnSystemContext(['<session_command_center>\n后台任务由宿主安排。\n</session_command_center>'], WAKE_INPUT.content);
    const [denied] = await seal([{ ...ORIGINAL_REQUEST, content }, WAKE_INPUT], 'denied', new Set(['c1']), prompt);
    expect(denied.error?.trimEnd().endsWith(language)).toBe(true);
  });

  it('stays unmarked in an ordinary foreground turn, even after an earlier wake turn', async () => {
    const later: Message = { id: 'u2', role: 'user', content: '再帮我看看纪要', timestamp: 9 };
    for (const messages of [[ORIGINAL_REQUEST], [ORIGINAL_REQUEST, WAKE_INPUT, later]]) {
      for (const result of await seal(messages, 'denied', new Set(['c1']))) {
        expect(result.metadata).not.toHaveProperty('backgroundWake');
      }
    }
  });

  it('stays unmarked in a background task run (relayed delegated-task input)', async () => {
    for (const result of await seal([ORIGINAL_REQUEST, DELEGATED_INPUT], 'denied', new Set(['c1']))) {
      expect(result.metadata).not.toHaveProperty('backgroundWake');
    }
  });

  it('stays unmarked for goal / repair seals in a wake turn (not an off-face call)', async () => {
    for (const kind of ['goal', 'repair'] as const) {
      for (const result of await seal([ORIGINAL_REQUEST, WAKE_INPUT], kind)) {
        expect(result.metadata).toEqual({ skipped: true, bounced: true });
      }
    }
  });
});
