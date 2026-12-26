// 门打回整批工具调用时，合成的 tool 结果文本是模型最容易原样转述给用户的一句话：
// 不许带内部机制黑话，错误码 / 元数据保持不变。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { getInabilityReplyGuidance } from '../../../src/shared/inabilityReplyContract';
import { sealBouncedToolCalls } from '../../../src/host/agent/runtime/bouncedToolCallSeal';
import { getConfigService } from '../../../src/host/services/core/configService';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';

vi.mock('../../../src/host/agent/runtime/turnQuality', () => ({ attachTurnQualityMetadata: () => undefined }));
vi.mock('../../../src/host/services/core/configService', () => ({ getConfigService: vi.fn() }));

const BANNED = /被禁用|本轮|这一轮|本次运行|disabled for this|tool face|bash|shell/i;
const CHINESE_PROMPT = '按 corporate 风格生成 8 页季度汇报 PPT';

function setUiLanguage(language: 'en' | 'zh') {
  vi.mocked(getConfigService).mockReturnValue({ getSettings: () => ({ ui: { language } }) } as ReturnType<typeof getConfigService>);
}

async function seal(kind: 'goal' | 'denied' | 'repair', denied?: Set<string>, runUserPrompt = '', firstCall?: ToolCall) {
  const persisted: Message[] = [];
  let n = 0;
  const contextAssembly = {
    generateId: () => `m${++n}`,
    addAndPersistMessage: vi.fn(async (m: Message) => { persisted.push(m); }),
  } as unknown as ContextAssembly;
  const ctx = { onEvent: vi.fn(), turn: { effortLevel: undefined, currentTurnId: 't1', runUserPrompt } } as unknown as RuntimeContext;
  const calls = [
    firstCall ?? { id: 'c1', name: 'Bash', arguments: { command: 'rm x' } },
    { id: 'c2', name: 'Read', arguments: { file_path: 'a' } },
  ] as ToolCall[];
  await sealBouncedToolCalls({ ctx, contextAssembly }, { content: '' } as ModelResponse, calls, kind, denied);
  return persisted.find((m) => m.role === 'tool')!.toolResults!;
}

describe('sealBouncedToolCalls wording', () => {
  beforeEach(() => setUiLanguage('zh'));

  it.each(['delegate_task', 'spawn_agent', 'delegate_session'])('English UI and Chinese request show the hand-off reason for refused %s', async (name) => {
    setUiLanguage('en');
    const [result] = await seal('denied', new Set(['c1']), CHINESE_PROMPT, { id: 'c1', name, arguments: {} });
    expect(result.userMessage).toBe('This was not handed to a background task, and nothing was changed.');
    expect(result.userMessage).not.toMatch(/command|\p{Script=Han}/iu);
  });

  describe.each([
    {
      language: 'en',
      command: 'The command did not run, and nothing was changed. I can inspect the affected items first or hand it to a background task, which will ask you before acting.',
      offer: ' I can inspect the affected items first or hand it to a background task, which will ask you before acting.',
      action: 'This action did not run, and nothing was changed.',
    },
    {
      language: 'zh',
      command: '命令没有运行，相关内容没有改动。我可以先帮你查看要处理的内容，或交给后台任务，操作前会先问你。',
      offer: '我可以先帮你查看要处理的内容，或交给后台任务，操作前会先问你。',
      action: '这个操作没有执行，相关内容没有改动。',
    },
  ] as const)('$language UI', ({ language, command, action, offer }) => {
    beforeEach(() => setUiLanguage(language));

    it.each(['ExcelAutomate', 'Write'])('refused %s shows a neutral reason without a command or background offer', async (name) => {
      const [result] = await seal('denied', new Set(['c1']), CHINESE_PROMPT, { id: 'c1', name, arguments: {} });
      expect(result.userMessage).toBe(action);
      expect(result.userMessage).not.toMatch(/command|命令|background|后台/i);
    });

    it.each(['calendar_delete_event', 'reminders_delete'])('refused %s offers inspection or hand-off only when denied directly', async (name) => {
      const call = { id: 'c1', name, arguments: {} };
      const [denied] = await seal('denied', new Set(['c1']), CHINESE_PROMPT, call);
      expect(denied.userMessage).toBe(action + offer);
      expect(denied.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');

      const [skipped] = await seal('denied', new Set(['c2']), CHINESE_PROMPT, call);
      expect(skipped.userMessage).toBe(action);
      expect(skipped.metadata?.code).toBe('TOOL_BATCH_SKIPPED');
    });

    it('refused Bash keeps the command offer and its skipped Read sibling gets a neutral reason', async () => {
      const [bash, read] = await seal('denied', new Set(['c1']), CHINESE_PROMPT);
      expect(bash.userMessage).toBe(command);
      // N-FIX-INABILITY-REPLY-GENERIC-SAYS-COMMAND-FOR-NON-COMMAND: skipped Read is not a command and needs no hand-off offer.
      expect(read.userMessage).toBe(action);
    });
  });

  it('English UI preserves Chinese model guidance for the denied and skipped calls', async () => {
    setUiLanguage('en');
    for (const result of await seal('denied', new Set(['c1']), CHINESE_PROMPT)) {
      expect(result.error).toBe(getInabilityReplyGuidance(CHINESE_PROMPT));
      expect(result.error).toContain('用中文回复');
    }
  });

  it('Chinese UI shows the Chinese hand-off reason for refused delegate_task', async () => {
    const [result] = await seal('denied', new Set(['c1']), CHINESE_PROMPT, { id: 'c1', name: 'delegate_task', arguments: {} });
    expect(result.userMessage).toBe('这件事没有交给后台去做，相关内容没有改动。');
    expect(result.userMessage).not.toContain('命令');
  });

  it('denied: denied call and skipped sibling read as everyday speech, codes/metadata unchanged', async () => {
    const results = await seal('denied', new Set(['c1']));
    expect(results.map((r) => r.error)).toHaveLength(2);
    for (const r of results) {
      expect(r.error).not.toMatch(BANNED);
      expect(r.error).toBe(getInabilityReplyGuidance('', 'zh'));
      expect(r.success).toBe(false);
      expect(r.metadata).toMatchObject({ skipped: true, bounced: true });
    }
    expect(results[0].metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
    expect(results[1].metadata?.code).toBe('TOOL_BATCH_SKIPPED');
    expect(results[0].error).toContain('没有执行');
  });

  it('denied without explicit call ids still relays the shared contract', async () => {
    for (const result of await seal('denied')) {
      expect(result.error).toBe(getInabilityReplyGuidance('', 'zh'));
      expect(result.metadata).toEqual({ skipped: true, bounced: true });
    }
  });

  it('English request with Chinese scaffolding relays English guidance to both denied and skipped calls', async () => {
    const prompt = wrapWithTurnSystemContext(['只查看当前任务文件夹。没有上传附件，不要搜索其他位置。'],
      'Please compress the notes folder into notes-backup.zip in the current directory.');
    const results = await seal('denied', new Set(['c1']), prompt);
    for (const result of results) expect(result.error).toBe(getInabilityReplyGuidance(prompt));
    expect(results[0].metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
    expect(results[1].metadata?.code).toBe('TOOL_BATCH_SKIPPED');
  });

  it('records a localized-reason code for the real sibling skipped by goal completion', async () => {
    const [completion, sibling] = await seal('goal', undefined, '', {
      id: 'c1', name: 'attempt_completion', arguments: { summary: 'Done' },
    });
    expect(completion.metadata).toEqual({ skipped: true, bounced: true });
    expect(sibling).toMatchObject({ success: false, metadata: {
      code: 'GOAL_COMPLETION_BATCH_SKIPPED', skipped: true, bounced: true,
    } });
  });

  it('goal / repair bounce texts also stay free of mechanism tokens', async () => {
    for (const kind of ['goal', 'repair'] as const) {
      for (const r of await seal(kind)) expect(r.error).not.toMatch(BANNED);
    }
  });
});
