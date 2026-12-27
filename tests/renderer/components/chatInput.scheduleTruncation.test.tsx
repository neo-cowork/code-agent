// @vitest-environment jsdom
// N-FIX-SCHEDULE-CMD-SWALLOWED-ON-TRUNCATION：/schedule 的解析回复撞 max_tokens（realrun143：
// neohorse-1.5-flash-preview 两次 finishReason "length"）时，输入框不能被静默清空。
// 整条链路走真实代码：useChatInputSubmit → cronClient（真实 CronHookError）→ window.domainAPI →
// host cron 路由的 generateFromPrompt。唯一的模型替身是 ModelRouter.chat，返回它的真实形状
// { content, finishReason }；host 日志替身只把 warn 原样转到 stderr（不写用户日志目录）。
import { useState } from 'react';
import type React from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { IPCRequest } from '../../../src/shared/ipc';
import { MODEL_MAX_TOKENS } from '../../../src/shared/constants';

const h = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  chat: vi.fn(),
  hostWarn: vi.fn((context: string, message: string, ...data: unknown[]) => {
    console.warn(`[host] WARN [${context}] ${message}`, ...data);
  }),
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/host/platform', async () => ({
  ipcHost: (await import('../../../src/host/platform/ipcRegistry')).ipcHost,
}));
vi.mock('../../../src/host/model/modelRouter', () => ({
  ModelRouter: class {
    chat(...args: unknown[]) {
      return h.chat(...args);
    }
  },
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ models: { default: '', providers: {} } }), getApiKey: () => '' }),
}));
vi.mock('../../../src/host/cron/cronService', () => ({ getCronService: () => ({}) }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ getSession: async () => null }) }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: (context: string) => ({
    debug: () => undefined,
    info: () => undefined,
    error: () => undefined,
    warn: (message: string, ...data: unknown[]) => h.hostWarn(context, message, ...data),
  }),
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: h.toast }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: h.language === 'en' ? en : zh, language: h.language }) };
});

import { handlers } from '../../../src/host/platform/ipcRegistry';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { registerCronHandlers } from '../../../src/host/ipc/cron.ipc';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import {
  useChatInputSubmit,
  type UseChatInputSubmitParams,
} from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';
import { useScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { useComposerDraftPersistence } from '../../../src/renderer/components/features/chat/ChatInput/useComposerDraftPersistence';
import {
  COMPOSER_DRAFT_DEBOUNCE_MS,
  composerDraftStorageKey,
  readComposerDraftEntries,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';

const command = '/schedule 每周一上午9点，把上周的未读邮件汇总成一份周报';
// router.chat 的真实截断形状：半截 JSON + finishReason "length"。
const truncated = {
  content: '{"name":"每周邮件周报","description":"每周一上午 9 点汇总上周未读邮件","enabled":true,"scheduleType":"cron","schedule":{"type":"cron","expression":"0 9 * * 1","timezone":"Asia/Sh',
  finishReason: 'length',
};
const complete = {
  content: JSON.stringify({
    name: '每周邮件周报',
    enabled: true,
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * 1', timezone: 'Asia/Shanghai' },
    action: { type: 'agent', agentType: 'default', prompt: '汇总上周的未读邮件，整理成周报' },
  }),
  finishReason: 'stop',
};

function makeParams(value: string, setValue: React.Dispatch<React.SetStateAction<string>>): UseChatInputSubmitParams {
  return {
    value,
    setValue,
    attachments: [],
    voiceInputContext: null,
    pendingAppshot: null,
    pendingPromptCommand: null,
    pendingAgentSelection: null,
    currentSessionId: 'session-1',
    isProcessing: false,
    disabled: false,
    isUploading: false,
    onSend: vi.fn().mockResolvedValue(true),
    agentEntries: [],
    buildEnvelope: vi.fn((content: string) => ({ content })) as never,
    openAgentCommand: vi.fn(),
    addToInputHistory: vi.fn(),
    clearAppshot: vi.fn(),
    inputAreaRef: { current: null },
    setAttachments: vi.fn(),
    setVoiceInputContext: vi.fn(),
    setPendingPromptCommand: vi.fn(),
    setPendingAgentSelection: vi.fn(),
    setScheduleComposerOpen: vi.fn(),
    openGoalConfirm: vi.fn(),
    closeGoalConfirm: vi.fn(),
    openSeedComposer: vi.fn(),
    setActiveAgentId: vi.fn(),
  };
}

/** 输入框是真实 useState：setValue 的函数式更新与 ChatInput/index.tsx 同源。 */
function useComposer() {
  const [value, setValue] = useState(command);
  const schedule = useScheduleDraft('session-1');
  const submit = useChatInputSubmit({ ...makeParams(value, setValue), scheduleDraft: schedule });
  return { value, setValue, pendingScheduleDraft: schedule.pendingScheduleDraft, handleSubmit: submit.handleSubmit };
}

/** 加上真实草稿保管（useComposerDraftPersistence），接线与 ChatInput/index.tsx 相同。 */
function useComposerWithDraftStore() {
  const [value, setValue] = useState(command);
  const draft = useComposerDraftPersistence({ sessionId: 'session-1', sessionless: false, value, setValue });
  const schedule = useScheduleDraft('session-1');
  const submit = useChatInputSubmit({
    ...makeParams(value, setValue),
    scheduleDraft: schedule,
    onComposerDraftOptimisticClear: draft.noteOptimisticClear,
    onComposerDraftSendSettled: draft.noteSendSettled,
  });
  return { value, setValue, notice: draft.notice, pendingScheduleDraft: schedule.pendingScheduleDraft, handleSubmit: submit.handleSubmit };
}

const waitPastDraftDebounce = () => new Promise((resolve) => setTimeout(resolve, COMPOSER_DRAFT_DEBOUNCE_MS + 100));

async function send() {
  const view = renderHook(() => useComposer());
  await act(async () => {
    await view.result.current.handleSubmit({ preventDefault: vi.fn() } as never);
  });
  return view.result;
}

const rendererWarns = (warn: MockInstance<typeof console.warn>) => warn.mock.calls
  .filter(([line]) => String(line).includes('[ScheduleCreation] Schedule draft not created'))
  .map(([, meta]) => meta);
const hostWarns = (message: string) => h.hostWarn.mock.calls.filter(([, logged]) => logged === message).map(([, , data]) => data);

describe('/schedule 解析回复撞 max_tokens', () => {
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    vi.clearAllMocks();
    h.language = 'zh';
    h.chat.mockReset();
    handlers.clear();
    registerCronHandlers();
    vi.stubGlobal('domainAPI', {
      invoke: (domain: string, action: string, payload: unknown) => handlers.get(domain)!(null as never, { action, payload } as IPCRequest),
    });
    useSessionStore.setState({ currentSessionId: 'session-1' });
    warn = vi.spyOn(console, 'warn');
  });

  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  it.each([
    ['zh', '创建定时任务失败：这次没能理解成定时任务，请再说一次或手动新建'],
    ['en', "Failed to create the scheduled task: Couldn't understand this as a scheduled task. Please say it again or create it manually"],
  ] as const)('%s：放大上限重试后仍截断 → 说人话的失败提示，原命令回到输入框', async (language, message) => {
    h.language = language;
    h.chat.mockResolvedValueOnce(truncated).mockResolvedValueOnce(truncated);

    const result = await send();

    expect(handlers.has(IPC_DOMAINS.CRON)).toBe(true);
    expect(h.chat.mock.calls.map(([request]) => (request as { maxTokens: number }).maxTokens)).toEqual([MODEL_MAX_TOKENS.COMPACT, MODEL_MAX_TOKENS.DEFAULT]);
    expect(hostWarns('Schedule draft reply truncated').map((data) => (data as { attempt: number }).attempt)).toEqual([1, 2]);
    expect(h.toast.error).toHaveBeenCalledExactlyOnceWith(message);
    expect(result.current.value).toBe(command);
    expect(result.current.pendingScheduleDraft).toBeNull();
    expect(rendererWarns(warn)).toEqual([{ reason: 'truncated', code: 'TRUNCATED_RESPONSE' }]);
  });

  it('首答截断、放大重试完整 → 出确认卡，输入框保持清空', async () => {
    h.chat.mockResolvedValueOnce(truncated).mockResolvedValueOnce(complete);

    const result = await send();

    expect(result.current.pendingScheduleDraft?.input).toMatchObject({ name: '每周邮件周报', schedule: { type: 'cron', expression: '0 9 * * 1' } });
    expect(result.current.value).toBe('');
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(hostWarns('Schedule draft reply truncated')).toHaveLength(1);
    expect(rendererWarns(warn)).toEqual([]);
  });

  it('解析失败与「不是定时任务」也还回原命令，日志 reason 与截断分开', async () => {
    h.chat.mockResolvedValueOnce({ content: '好的，我会每周一提醒你。', finishReason: 'stop' });
    const parseFailed = await send();
    expect(parseFailed.current.value).toBe(command);
    expect(h.toast.error).toHaveBeenLastCalledWith('创建定时任务失败：草案没有生成成功，请稍后重试');

    h.chat.mockResolvedValueOnce({ content: '{"name":"随便聊聊"}', finishReason: 'stop' });
    const noIntent = await send();
    expect(noIntent.current.value).toBe(command);
    expect(h.toast.error).toHaveBeenLastCalledWith('创建定时任务失败：AI 返回的定时任务草案格式异常，请重试');

    expect(hostWarns('Schedule draft reply unparsable').map((data) => (data as { reason: string }).reason)).toEqual(['parse_failed']);
    expect(rendererWarns(warn)).toEqual([
      { reason: 'parse_failed', code: 'PARSE_ERROR' },
      { reason: 'no_schedule_intent', code: undefined },
    ]);
  });

  it('截断后原命令回到输入框、再按 Enter 出确认卡：卡旁不冒「上次输入框里还有一段内容」，成功后存稿删掉', async () => {
    localStorage.clear();
    h.chat
      .mockResolvedValueOnce(truncated).mockResolvedValueOnce(truncated)
      .mockResolvedValueOnce(truncated).mockResolvedValueOnce(complete);
    const view = renderHook(() => useComposerWithDraftStore());
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: vi.fn() } as never);
    });
    expect(view.result.current.value).toBe(command);
    expect(view.result.current.notice).toBeNull();
    // 用户读失败提示的工夫里，还回来的原命令已按防抖落成存稿
    await act(waitPastDraftDebounce);

    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: vi.fn() } as never);
    });
    expect(view.result.current.pendingScheduleDraft?.input).toMatchObject({ name: '每周邮件周报' });
    expect(view.result.current.value).toBe('');
    expect(view.result.current.notice).toBeNull();
    await act(waitPastDraftDebounce);
    expect(view.result.current.notice).toBeNull();
    localStorage.clear();
  });

  it('等待期间已经输入新内容 → 不覆盖；已切到别的会话 → 不把命令带过去', async () => {
    let releaseTyped!: () => void;
    h.chat.mockImplementationOnce(() => new Promise((resolve) => { releaseTyped = () => resolve(truncated); }))
      .mockResolvedValueOnce(truncated);
    const typed = renderHook(() => useComposer());
    let pending!: Promise<unknown>;
    act(() => {
      pending = typed.result.current.handleSubmit({ preventDefault: vi.fn() } as never) as Promise<unknown>;
    });
    await vi.waitFor(() => expect(h.chat).toHaveBeenCalledTimes(1));
    act(() => typed.result.current.setValue('换个说法：每周一早上发周报'));
    await act(async () => {
      releaseTyped();
      await pending;
    });
    expect(typed.result.current.value).toBe('换个说法：每周一早上发周报');
    expect(h.toast.error).toHaveBeenCalledTimes(1);

    let releaseSwitched!: () => void;
    h.chat.mockImplementationOnce(() => new Promise((resolve) => { releaseSwitched = () => resolve(truncated); }))
      .mockResolvedValueOnce(truncated);
    const switched = renderHook(() => useComposer());
    act(() => {
      pending = switched.result.current.handleSubmit({ preventDefault: vi.fn() } as never) as Promise<unknown>;
    });
    await vi.waitFor(() => expect(h.chat).toHaveBeenCalledTimes(3));
    act(() => useSessionStore.setState({ currentSessionId: 'session-2' }));
    await act(async () => {
      releaseSwitched();
      await pending;
    });
    expect(switched.result.current.value).toBe('');
    expect(h.toast.error).toHaveBeenCalledTimes(2);
  });

  it('I1：/schedule 解析期间再发一条普通消息成功，不会把仍在解析的 /schedule 亮成未发送草稿，解析完成后两段都清空', async () => {
    localStorage.clear();
    const key = composerDraftStorageKey('session-1', false)!;
    let releaseSchedule!: () => void;
    h.chat.mockImplementationOnce(() => new Promise((resolve) => {
      releaseSchedule = () => resolve(complete);
    }));

    const view = renderHook(() => useComposerWithDraftStore());
    let pendingSchedule!: Promise<unknown>;
    act(() => {
      pendingSchedule = view.result.current.handleSubmit({ preventDefault: vi.fn() } as never) as Promise<unknown>;
    });
    await vi.waitFor(() => expect(h.chat).toHaveBeenCalledTimes(1));

    // 解析期间再发一条普通消息并立即成功
    act(() => view.result.current.setValue('hello'));
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: vi.fn() } as never);
    });

    // hello 已发掉，但 /schedule 仍在解析中：不得把 /schedule 当成未发送草稿亮出来
    expect(view.result.current.notice).toBeNull();
    expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual([command]);

    // /schedule 解析完成出确认卡：存稿应彻底清空，不残留在 localStorage
    await act(async () => {
      releaseSchedule();
      await pendingSchedule;
    });
    expect(view.result.current.pendingScheduleDraft?.input).toMatchObject({ name: '每周邮件周报' });
    expect(view.result.current.notice).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    localStorage.clear();
  });
});
