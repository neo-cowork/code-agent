// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentErrorMetadata, Message } from '../../../src/shared/contract';

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  writeText: vi.fn(),
  dispatchEvent: vi.spyOn(window, 'dispatchEvent'),
}));

// 语言可切换的 i18n mock（黑话回归测试要同时渲染 zh/en 卡片）
const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: i18nState.language === 'en' ? en : zh, language: i18nState.language }) };
});

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

import {
  AgentErrorPresentation,
  buildAgentErrorReport,
  resolveAgentErrorCopy,
} from '../../../src/renderer/components/features/chat/AgentErrorCard';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { classifyAgentError } from '../../../src/shared/utils/agentErrorClassification';
import { extractReadableProviderReason } from '../../../src/renderer/utils/genericProviderReason';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { OPEN_MODEL_SWITCHER_EVENT } from '../../../src/renderer/components/StatusBar/ModelSwitcher';

function makeError(overrides: Partial<AgentErrorMetadata> = {}): AgentErrorMetadata {
  return {
    category: 'model_not_found',
    code: 'RUN_FAILED',
    httpStatus: 404,
    rawMessage: 'AI_APICallError: Not Found',
    modelId: 'my-custom-model',
    timestamp: 1_720_000_000_000,
    ...overrides,
  };
}

function renderCard(error: AgentErrorMetadata, messageId = 'assistant-1', sessionId = 'session-1') {
  return render(<AgentErrorPresentation error={error} messageId={messageId} sessionId={sessionId} />);
}

describe('AgentErrorCard', () => {
  beforeEach(() => {
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
    mocks.writeText.mockReset().mockResolvedValue(undefined);
    mocks.dispatchEvent.mockClear();
    Object.assign(navigator, { clipboard: { writeText: mocks.writeText } });
    useSessionStore.setState({ runningSessionIds: new Set() });
    useAppStore.setState({ developerMode: false });
  });

  afterEach(() => {
    cleanup();
    useMessageActionStore.getState().unregister();
  });

  it('renders title, suggestion and detail line from category + metadata', () => {
    useAppStore.setState({ developerMode: true });
    renderCard(makeError());

    expect(screen.getByText('模型接口或模型名称不匹配')).toBeTruthy();
    expect(screen.getByText(/接口地址/)).toBeTruthy();
    expect(screen.getByText(/RUN_FAILED/)).toBeTruthy();
    expect(screen.getByText('HTTP 404')).toBeTruthy();
  });

  it('余额不足精确提示充值，只给检查账号，不引导重试或换个模型', () => {
    renderCard(makeError({ category: 'insufficient_balance', httpStatus: 402 }));

    expect(screen.getByText('这个账号余额不足')).toBeTruthy();
    expect(screen.getByText('去供应商后台充值后即可继续')).toBeTruthy();
    expect(screen.getByRole('button', { name: '检查账号' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /换个模型/ })).toBeNull();
  });

  it.each(['model_not_found', 'forbidden', 'bad_request', 'concurrency', 'network'] as const)(
    'shows 换个模型 but not 新开会话 for model-ish category %s',
    (category) => {
      renderCard(makeError({ category, httpStatus: undefined }));

      expect(screen.getByRole('button', { name: /换个模型/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /新开会话/ })).toBeNull();
      expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /复制错误报告/ })).toBeNull();
    },
  );

  it.each(['context_length', 'generic'] as const)(
    'shows 新开会话 but not 换个模型 for category %s',
    (category) => {
      renderCard(makeError({ category, httpStatus: undefined }));

      expect(screen.getByRole('button', { name: /新开会话/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /换个模型/ })).toBeNull();
    },
  );

  it('fills context-length suggestion with token counts', () => {
    renderCard(makeError({
      category: 'context_length',
      code: 'CONTEXT_LENGTH_EXCEEDED',
      requestedTokens: 4481000,
      maxTokens: 4000000,
    }));

    expect(screen.getByText(/4481K tokens/)).toBeTruthy();
    expect(screen.getByText(/4000K tokens/)).toBeTruthy();
  });

  it.each([
    ['zh', 3, '已自动降级保留最近 3 轮', '剩下的内容约 210K tokens，超过可用的 200K tokens。请缩小这次请求的范围'],
    ['zh', 1, '已自动降级保留最近 1 轮', '请缩小这次请求的范围'],
    ['en', 3, 'Neo automatically trimmed this conversation to the most recent 3 rounds', 'What remains is about 210K tokens, over the 200K tokens available. Narrow this request'],
    ['en', 1, 'Neo automatically trimmed this conversation to the most recent 1 round,', 'Narrow this request'],
  ] as const)('starts the exhausted-ladder card with the downgrade notice (%s, %i)', (language, retainedRounds, notice, advice) => {
    i18nState.language = language;
    try {
      renderCard(makeError({
        category: 'context_length', code: 'CONTEXT_LENGTH_EXCEEDED',
        requestedTokens: 210_000, maxTokens: 200_000, retainedRounds,
      }));
      const text = screen.getByRole('alert').textContent ?? '';
      expect(text.startsWith(notice)).toBe(true);
      expect(text.indexOf(advice)).toBeGreaterThan(notice.length);
    } finally {
      i18nState.language = 'zh';
    }
  });

  it.each([
    ['zh', '已自动降级保留最近 2 轮', '剩下的内容仍超过模型能接收的长度。请缩小这次请求的范围'],
    ['en', 'Neo automatically trimmed this conversation to the most recent 2 rounds', 'What remains is still longer than the model accepts. Narrow this request'],
  ] as const)('gives no token counts when the provider sent none (%s)', (language, notice, advice) => {
    i18nState.language = language;
    try {
      renderCard(makeError({ category: 'context_length', code: 'CONTEXT_LENGTH_EXCEEDED', retainedRounds: 2 }));
      const text = screen.getByRole('alert').textContent ?? '';
      expect(text.startsWith(notice)).toBe(true);
      expect(text).toContain(advice);
      expect(text).not.toMatch(/tokens|\{|NaN|undefined/);
    } finally {
      i18nState.language = 'zh';
    }
  });

  it.each([
    ['zh', '对话长度超出模型上下文限制', '建议新开一个会话继续对话。'],
    ['en', 'Conversation exceeds the model context limit', 'Start a new session to continue.'],
  ] as const)('keeps the context-length card unchanged when no ladder ran (%s)', (language, title, advice) => {
    i18nState.language = language;
    try {
      renderCard(makeError({
        category: 'context_length', code: 'CONTEXT_LENGTH_EXCEEDED', requestedTokens: 210_000, maxTokens: 200_000,
      }));
      const text = screen.getByRole('alert').textContent ?? '';
      expect(text.startsWith(title)).toBe(true);
      expect(text).toContain(advice);
    } finally {
      i18nState.language = 'zh';
    }
  });

  it('shows localized image-limit guidance and avoids a guaranteed-failing retry', () => {
    renderCard(makeError({
      category: 'image_payload',
      code: 'IMAGE_PAYLOAD_EXCEEDED',
      httpStatus: 413,
    }));

    expect(screen.getByText('图片太多或文件太大，模型无法接收')).toBeTruthy();
    expect(screen.getByText(/分批发送/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
    expect(screen.getByRole('button', { name: /新开会话/ })).toBeTruthy();
  });

  it('hides the detail line when no code/httpStatus/traceId/model present', () => {
    const { container } = renderCard(makeError({
      code: undefined,
      httpStatus: undefined,
      traceId: undefined,
      modelId: undefined,
      provider: undefined,
    }));
    expect(container.querySelector('.font-mono')).toBeNull();
  });

  it.each([
    { developerMode: false, detailsVisible: false },
    { developerMode: true, detailsVisible: true },
  ])(
    '模型行与技术详情都只对开发者露出（N-UI-AGENT-ERROR-REPEAT-COLLAPSE）：$developerMode',
    ({ developerMode, detailsVisible }) => {
      useAppStore.setState({ developerMode });
      renderCard(makeError({ provider: 'custom-100xlabs', modelId: 'claude-opus-4-8' }));

      const modelLine = screen.queryByText('实际使用 claude-opus-4-8');
      expect(Boolean(modelLine)).toBe(detailsVisible);

      const details = screen.queryByText('查看技术详情')?.closest('details') ?? null;
      expect(Boolean(details)).toBe(detailsVisible);
      if (detailsVisible) {
        // 服务商仍然露出，自定义服务显示成名字，不露 custom-* id（复制的错误报告里保留 id）
        expect(details?.textContent).toContain('服务商 100xlabs');
        expect(details?.textContent).not.toContain('custom-100xlabs');
      }
    },
  );

  it('retry re-sends the preceding user message through the registered sender', () => {
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => [
      { id: 'user-1', role: 'user', content: '帮我写个脚本', timestamp: 1 },
      { id: 'assistant-1', role: 'assistant', content: '', timestamp: 2 },
    ]);

    renderCard(makeError());
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    expect(send).toHaveBeenCalledWith('帮我写个脚本');
  });

  it('disables retry while the session is running', () => {
    useSessionStore.setState({ runningSessionIds: new Set(['session-1']) });
    renderCard(makeError());

    const retry = screen.getByRole('button', { name: /重试/ }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
  });

  it('switch model asks the ModelSwitcher to open', () => {
    renderCard(makeError());
    fireEvent.click(screen.getByRole('button', { name: /换个模型/ }));

    expect(mocks.dispatchEvent).toHaveBeenCalled();
    const event = mocks.dispatchEvent.mock.calls.map(([e]) => e).find(
      (e) => (e as Event).type === OPEN_MODEL_SWITCHER_EVENT,
    );
    expect(event).toBeTruthy();
  });

  it('bad_request: zh 卡片给出白话建议、无「服务商返回」行、换个模型按钮触发切换器', () => {
    renderCard(makeError({ category: 'bad_request', httpStatus: undefined, rawMessage: 'Bad Request' }));
    expect(screen.getByText('当前模型可能用不了')).toBeTruthy();
    expect(screen.queryByTestId('agent-error-provider-reason')).toBeNull();
    expect(screen.queryByText(/Bad Request/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /换个模型/ }));
    expect(mocks.dispatchEvent.mock.calls.some(([e]) => (e as Event).type === OPEN_MODEL_SWITCHER_EVENT)).toBe(true);
  });

  it('new session goes through the session store createSession path', () => {
    const createSession = vi.fn().mockResolvedValue(null);
    useSessionStore.setState({ createSession });
    renderCard(makeError({ category: 'context_length', code: 'CONTEXT_LENGTH_EXCEEDED' }));

    fireEvent.click(screen.getByRole('button', { name: /新开会话/ }));
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('copies a structured error report and toasts on success', async () => {
    useAppStore.setState({ developerMode: true });
    renderCard(makeError({ traceId: 'trace-123' }));
    fireEvent.click(screen.getByRole('button', { name: /复制错误报告/ }));

    await waitFor(() => expect(mocks.writeText).toHaveBeenCalledTimes(1));
    const report = mocks.writeText.mock.calls[0][0] as string;
    expect(report).toContain('模型接口或模型名称不匹配');
    expect(report).toContain('model_not_found');
    expect(report).toContain('RUN_FAILED');
    expect(report).toContain('404');
    expect(report).toContain('trace-123');
    expect(report).toContain('session-1');
    expect(report).toContain('my-custom-model');
    expect(report).toContain('AI_APICallError: Not Found');
    expect(report).toContain(new Date(1_720_000_000_000).toISOString());
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });

  it('toasts an error when clipboard write fails', async () => {
    useAppStore.setState({ developerMode: true });
    mocks.writeText.mockRejectedValue(new Error('denied'));
    renderCard(makeError());
    fireEvent.click(screen.getByRole('button', { name: /复制错误报告/ }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
  });

  it('rate_limited renders as one quiet retry line and reuses regenerateMessage', () => {
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => [
      { id: 'user-1', role: 'user', content: '再试一次', timestamp: 1 },
      { id: 'assistant-1', role: 'assistant', content: '', timestamp: 2 },
    ]);

    render(
      <AgentErrorPresentation
        error={makeError({ category: 'rate_limited', code: 'RATE_LIMITED', httpStatus: 429 })}
        messageId="assistant-1"
        sessionId="session-1"
      />,
    );

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('rate-limited-error-line').className).toContain('text-xs');
    expect(screen.getByText('模型服务暂时限流，稍后重试')).toBeTruthy();
    expect(screen.queryByText(/实际使用/)).toBeNull();
    expect(screen.queryByText(/查看技术详情/)).toBeNull();
    expect(screen.queryByText(/换个模型/)).toBeNull();
    expect(screen.queryByText(/复制错误报告/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(send).toHaveBeenCalledWith('再试一次');
  });

  it('rate_limited exposes diagnostics and report only in developer mode', () => {
    useAppStore.setState({ developerMode: true });
    render(
      <AgentErrorPresentation
        error={makeError({
          category: 'rate_limited',
          provider: 'deepseek',
          code: 'RATE_LIMITED',
          httpStatus: 429,
          traceId: 'trace-rate-limit',
        })}
        messageId="assistant-1"
        sessionId="session-1"
      />,
    );

    expect(screen.getByText('查看技术详情')).toBeTruthy();
    expect(screen.getByText('错误码 RATE_LIMITED')).toBeTruthy();
    expect(screen.getByText('HTTP 429')).toBeTruthy();
    expect(screen.getByText('Trace ID trace-rate-limit')).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制错误报告' })).toBeTruthy();
  });

  it.each([false, true])(
    'goal-abort provider failure keeps diagnostics off the user card in developerMode=%s',
    (developerMode) => {
      useAppStore.setState({ developerMode });
      renderCard(makeError({
        category: 'generic',
        provider: 'deepseek',
        modelId: 'deepseek-v4-flash',
        rawMessage: 'Too Many Requests',
        goalAbort: true,
      }));

      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.queryByText(/deepseek-v4-flash/)).toBeNull();
      expect(screen.queryByText(/Too Many Requests/)).toBeNull();
      expect(screen.queryByText(/查看技术详情/)).toBeNull();
      expect(screen.queryByRole('button', { name: '复制错误报告' })).toBeNull();
      expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '新开会话' })).toBeTruthy();
    },
  );

  it('auth keeps the card but hides copy report outside developer mode', () => {
    renderCard(makeError({ category: 'auth', httpStatus: 401 }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '复制错误报告' })).toBeNull();

    cleanup();
    useAppStore.setState({ developerMode: true });
    renderCard(makeError({ category: 'auth', httpStatus: 401 }));
    expect(screen.getByRole('button', { name: '复制错误报告' })).toBeTruthy();
  });

  it('interrupted 显示「已中断」和重试，不提供换模型或检查账号，且 en 文案齐全', () => {
    renderCard(makeError({
      category: 'interrupted',
      code: 'RUN_INTERRUPTED',
      httpStatus: undefined,
      rawMessage: 'run interrupted by signal',
    }));

    expect(screen.getByText('已中断')).toBeTruthy();
    expect(screen.getByText('这次运行在给出任何回复之前被停掉了。可以重试。')).toBeTruthy();
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /换个模型/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /检查账号/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /新开会话/ })).toBeNull();
    expect(en.agentError.categories.interrupted).toEqual({
      title: 'Interrupted',
      suggestion: 'This run was stopped before any reply. You can retry.',
    });
  });
});

// N-FIX-OFFLINE-FAILURE-CARD-BASE-URL-JARGON：失败卡建议不许再露出 Base URL、/v1、
// Not Found、模型 ID 这类工程黑话。check-copy 的逐词棘轮没列 Base URL，这里用渲染级
// 断言兜底（真实 AgentErrorPresentation，zh/en 两条路径），堵住文案回归。
describe('AgentErrorPresentation 失败卡建议不含工程黑话', () => {
  const JARGON_RE = /Base URL|\/v1|Not Found|模型 ID|model ID/i;
  const findSuggestionLine = (report: string, label: string) =>
    report.split('\n').find((line) => line.startsWith(`${label}: `)) ?? '';

  beforeEach(() => {
    useSessionStore.setState({ runningSessionIds: new Set() });
    useAppStore.setState({ developerMode: false });
    i18nState.language = 'zh';
  });

  afterEach(() => {
    cleanup();
    useMessageActionStore.getState().unregister();
    i18nState.language = 'zh';
  });

  it.each(['zh', 'en'] as const)('%s network 断网卡：建议只谈网络与代理，无 Base URL', (language) => {
    i18nState.language = language;
    renderCard(makeError({ category: 'network', httpStatus: undefined }));

    const alertText = screen.getByRole('alert').textContent ?? '';
    expect(alertText).not.toMatch(JARGON_RE);
    if (language === 'zh') {
      expect(alertText).toContain('当前模型请求没有成功到达供应商。请检查网络连接或代理设置，稍后再重试。');
      expect(alertText).toContain('网络');
      expect(alertText).toContain('代理');
    } else {
      expect(alertText).toContain('The request never reached the provider. Check your network connection or proxy settings, then retry.');
      expect(alertText).toContain('network');
      expect(alertText).toContain('proxy');
    }
  });

  it.each(['zh', 'en'] as const)('%s model_not_found 404卡：讲成人话，无 Base URL、/v1、模型 ID', (language) => {
    i18nState.language = language;
    renderCard(makeError());

    const alertText = screen.getByRole('alert').textContent ?? '';
    expect(alertText).not.toMatch(JARGON_RE);
    if (language === 'zh') {
      expect(alertText).toContain('当前模型供应商找不到这个接口或模型（404）');
      expect(alertText).toContain('请检查接口地址和模型名称是否填对');
    } else {
      expect(alertText).toContain('The model provider could not find this endpoint or model (404)');
      expect(alertText).toContain('check that its service address and model name are correct');
    }
  });

  it('复制错误报告经 buildAgentErrorReport 携带新建议文案（zh 与 en）', async () => {
    useAppStore.setState({ developerMode: true });
    i18nState.language = 'zh';
    renderCard(makeError());
    fireEvent.click(screen.getByRole('button', { name: '复制错误报告' }));
    await waitFor(() => expect(mocks.writeText).toHaveBeenCalledTimes(1));
    const zhReport = mocks.writeText.mock.calls[0][0] as string;
    const zhSuggestionLine = findSuggestionLine(zhReport, zh.agentError.report.suggestion);
    expect(zhSuggestionLine).toContain('当前模型供应商找不到这个接口或模型（404）。如果用的是自定义模型，请检查接口地址和模型名称是否填对；也可以先切换到其他模型后重试。');
    expect(zhSuggestionLine).not.toMatch(JARGON_RE);

    cleanup();
    mocks.writeText.mockReset().mockResolvedValue(undefined);
    i18nState.language = 'en';
    renderCard(makeError({ category: 'network', httpStatus: undefined }));
    fireEvent.click(screen.getByRole('button', { name: en.agentError.actions.copyReport }));
    await waitFor(() => expect(mocks.writeText).toHaveBeenCalledTimes(1));
    const enReport = mocks.writeText.mock.calls[0][0] as string;
    const enSuggestionLine = findSuggestionLine(enReport, en.agentError.report.suggestion);
    expect(enSuggestionLine).toContain('The request never reached the provider. Check your network connection or proxy settings, then retry.');
    expect(enSuggestionLine).not.toMatch(JARGON_RE);
  });
});

describe('unsaved team message card', () => {
  beforeEach(() => useAppStore.setState({ developerMode: false }));
  afterEach(() => { cleanup(); i18nState.language = 'zh'; });

  it.each([
    ['TEAM_BRIEF_UNSAVED', 'zh', '最终结论没能写进这个会话', /资料库里.*切换到这个会话所在的空间/],
    ['TEAM_BRIEF_UNSAVED', 'en', 'The final conclusion could not be saved to this conversation', /in your Library.*switch to this conversation’s space/],
    ['TEAM_NOTICE_ARCHIVED', 'zh', '团队的收尾说明没能写进这个会话', /资料库里，标题以「未交付」开头.*切换到这个会话所在的空间/],
    ['TEAM_NOTICE_ARCHIVED', 'en', "The team's closing note could not be saved to this conversation", /in your Library, under a title starting with “Not delivered”.*switch to this conversation’s space/],
    // Nothing was kept, so the card must not send anyone looking for it.
    ['TEAM_NOTICE_UNSAVED', 'zh', '团队的收尾说明没能写进这个会话', /^(?!.*(资料库|面板)).*没有交付结论/s],
    ['TEAM_NOTICE_UNSAVED', 'en', "The team's closing note could not be saved to this conversation", /^(?!.*(Library|panel)).*delivered no conclusion/s],
  ] as const)('explains %s in %s and never offers to run the request again', (code, language, title, where) => {
    i18nState.language = language;
    const error = classifyAgentError({ code, message: code });
    if (!error) throw new Error('expected a failure card');
    renderCard(error);
    expect(screen.getByRole('alert').textContent).toContain(title);
    expect(screen.getByRole('alert').textContent).toMatch(where);
    expect(screen.getByRole('alert').textContent).not.toContain(code);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('usage_limit card', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz;
  });

  it('③ 说额度用完 + 本机时区恢复时间，给切换模型、没有重试按钮', () => {
    process.env.TZ = 'Asia/Shanghai';
    renderCard(makeError({ category: 'usage_limit', httpStatus: 429, usageWindowText: '5 小时', resetAt: '2026-11-03T09:34:10.000Z' }));
    expect(screen.getByText('5 小时额度已用完')).toBeTruthy();
    expect(screen.getByText(/预计 (?:2026\/)?11\/0?3 17:34 恢复/)).toBeTruthy();
    expect(screen.getByRole('button', { name: zh.agentError.actions.switchModel })).toBeTruthy();
    expect(screen.queryByRole('button', { name: zh.agentError.actions.retry })).toBeNull();
    expect(screen.queryByTestId('rate-limited-error-line')).toBeNull();
  });

  it('② 同一时刻在洛杉矶时区显示本地时间；解析不出时间时给「向服务商确认」而不是空白', () => {
    process.env.TZ = 'America/Los_Angeles';
    expect(resolveAgentErrorCopy({ category: 'usage_limit', usageWindowText: '5 小时', resetAt: '2026-11-03T09:34:10.000Z' }, zh).suggestion)
      .toMatch(/(?:2026\/)?11\/0?3 01:34(?!\d)/);
    const noTime = resolveAgentErrorCopy({ category: 'usage_limit' }, zh);
    expect(noTime.title).toBe('套餐额度已用完');
    expect(noTime.suggestion).toContain('向服务商确认');
    expect(resolveAgentErrorCopy({ category: 'usage_limit' }, en).suggestion).toContain('ask the provider');
  });

  it('⑤ 普通限流仍渲染灰字行 + 重试', () => {
    renderCard(makeError({ category: 'rate_limited', httpStatus: 429 }));
    expect(screen.getByTestId('rate-limited-error-line')).toBeTruthy();
    expect(screen.getByRole('button', { name: zh.agentError.actions.retry })).toBeTruthy();
  });
});

describe('resolveAgentErrorCopy / buildAgentErrorReport', () => {
  it('resolves copy per category with zh i18n', () => {
    expect(resolveAgentErrorCopy({ category: 'concurrency' }, zh).title).toBe('模型账号并发已满');
    expect(resolveAgentErrorCopy({ category: 'generic' }, zh).title).toBe('运行失败');
  });

  it('renders persisted double silence in the active language instead of the generic failure', () => {
    const error = { category: 'generic' as const, rawMessage: '模型连续两次没有响应。已完成的步骤都保留了。' };
    expect(resolveAgentErrorCopy(error, zh).suggestion).toContain('发送“/ 继续”接着做');
    const translated = resolveAgentErrorCopy(error, en, 'en-US');
    expect(translated.title).toContain('The model did not respond twice');
    expect(translated.suggestion).toContain('bottom right');
  });

  it('resolves image-limit copy in both languages', () => {
    expect(resolveAgentErrorCopy({ category: 'image_payload' }, zh)).toEqual({
      title: '图片太多或文件太大，模型无法接收',
      suggestion: '请新开会话，只带这次需要的图片；图片较多时分批发送，单张过大时先压缩后再发。',
    });
    expect(resolveAgentErrorCopy({ category: 'image_payload' }, en)).toEqual({
      title: 'There are too many images or the image files are too large',
      suggestion: 'Start a new session with only the images needed for this request. Send large sets in smaller batches, and compress oversized images before sending them.',
    });
  });

  it('request_feature_rejected: classified from the relay 400 text, readable copy in zh/en, never claims no web search', () => {
    const meta = classifyAgentError({ message: 'Responses API (400): {"error":{"code":"RESPONSES_FEATURE_NOT_SUPPORTED"}}' });
    expect(meta?.category).toBe('request_feature_rejected');
    for (const [t, needle] of [[zh, '切换'], [en, 'Switch']] as const) {
      const copy = resolveAgentErrorCopy({ category: 'request_feature_rejected' }, t);
      expect(copy.suggestion).toContain(needle);
      const text = `${copy.title}${copy.suggestion}`;
      expect(text).not.toContain('不支持联网');
      expect(text.toLowerCase()).not.toContain('does not support web search');
    }
  });

  it('falls back to generic copy for unknown categories', () => {
    expect(
      resolveAgentErrorCopy({ category: 'nope' as AgentErrorMetadata['category'] }, zh).title,
    ).toBe('运行失败');
  });

  it('omits missing fields from the report', () => {
    const error = makeError({ code: undefined, httpStatus: undefined, traceId: undefined, modelId: undefined });
    const { title, suggestion } = resolveAgentErrorCopy(error, zh);
    const report = buildAgentErrorReport({ error, title, suggestion, t: zh, language: 'zh', providerNames: {} });

    expect(report).not.toContain('错误码:');
    expect(report).not.toContain('HTTP');
    expect(report).not.toContain('Trace');
    expect(report).toContain('AI_APICallError: Not Found');
  });

  // 额度用尽 / 密钥无效：重试一万次都是同一个 401，按钮不该出现
  it('auth 档不给重试，只给换模型', () => {
    renderCard(makeError({ category: 'auth' }));

    expect(screen.queryByText('重试')).toBeNull();
    expect(screen.getByText('换个模型')).toBeTruthy();
  });
});

// 连续同因失败折叠（N-UI-AGENT-ERROR-REPEAT-COLLAPSE）：run 由投影层从消息列表推导，
// 这里钉住三件事——非最新的压成灰字行、最新整卡带连续次数、rate_limited 不参与折叠。
describe('AgentErrorPresentation 连续同因失败折叠', () => {
  beforeEach(() => {
    useSessionStore.setState({ runningSessionIds: new Set() });
    useAppStore.setState({ developerMode: false });
  });

  afterEach(() => {
    cleanup();
    useMessageActionStore.getState().unregister();
  });

  it('非段内最新：压成一行灰字「没有回复 · 原因」，无按钮、不抢 role=alert', () => {
    render(
      <AgentErrorPresentation
        error={makeError({ category: 'auth', httpStatus: 401 })}
        messageId="assistant-1"
        sessionId="session-1"
        run={{ runLength: 2, latest: false }}
      />,
    );

    const line = screen.getByTestId('agent-error-muted-line');
    expect(line.textContent).toBe('没有回复 · 账号没通过授权');
    expect(line.className).toContain('text-text-tertiary');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('段内最新且 runLength≥2：整卡说明连续次数，不可重试类（auth）给下一步、不怪用户，中文句间无空格', () => {
    const { container } = render(
      <AgentErrorPresentation
        error={makeError({ category: 'auth', httpStatus: 401 })}
        messageId="assistant-3"
        sessionId="session-1"
        run={{ runLength: 3, latest: true }}
      />,
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('同样的问题已连续出现 3 次。可以先换个模型继续，或按上面的提示处理好再发。')).toBeTruthy();
    expect(container.textContent).toContain('密钥可能填错、过期，或者额度用完了。同样的问题已连续出现 3 次。可以先换个模型继续，或按上面的提示处理好再发。');
    expect(container.textContent).not.toContain('。 同样');
    expect(container.textContent).not.toMatch(/不会好|再发也/);
    // 动作可见性不因折叠改变：auth 仍是换个模型 + 检查账号、无重试
    expect(screen.getByRole('button', { name: '换个模型' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '检查账号' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
  });

  it('可重试类（network）用中性措辞，只说次数、不给换模型以外的断言', () => {
    render(
      <AgentErrorPresentation
        error={makeError({ category: 'network' })}
        messageId="assistant-2"
        sessionId="session-1"
        run={{ runLength: 2, latest: true }}
      />,
    );

    expect(screen.getByText('同样的问题已连续出现 2 次。')).toBeTruthy();
    expect(screen.queryByText(/处理好再发/)).toBeNull();
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
  });

  it('runLength 1 或缺 run：不出现连续次数句，维持单次失败整卡', () => {
    const { unmount } = render(
      <AgentErrorPresentation
        error={makeError({ category: 'network' })}
        messageId="assistant-1"
        sessionId="session-1"
        run={{ runLength: 1, latest: true }}
      />,
    );
    expect(screen.queryByText(/连续/)).toBeNull();
    unmount();

    render(
      <AgentErrorPresentation
        error={makeError({ category: 'network' })}
        messageId="assistant-1"
        sessionId="session-1"
      />,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/连续/)).toBeNull();
  });

  it('同一轮内的重复报错（duplicate）整条不渲染', () => {
    const { container } = render(
      <AgentErrorPresentation
        error={makeError({ category: 'auth', httpStatus: 401 })}
        messageId="assistant-1"
        sessionId="session-1"
        run={{ runLength: 1, latest: false, duplicate: true }}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('agent-error-muted-line')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rate_limited 参与折叠：非段内最新压成灰字行「没有回复 · 模型服务暂时限流」，最新保留重试灰字行并附带连续次数句', () => {
    const { unmount } = render(
      <AgentErrorPresentation
        error={makeError({ category: 'rate_limited', httpStatus: 429 })}
        messageId="assistant-1"
        sessionId="session-1"
        run={{ runLength: 2, latest: false }}
      />,
    );

    const mutedLine = screen.getByTestId('agent-error-muted-line');
    expect(screen.queryByTestId('rate-limited-error-line')).toBeNull();
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();

    render(
      <AgentErrorPresentation
        error={makeError({ category: 'rate_limited', httpStatus: 429 })}
        messageId="assistant-2"
        sessionId="session-1"
        run={{ runLength: 2, latest: true }}
      />,
    );

    const latestLine = screen.getByTestId('rate-limited-error-line');
    expect(latestLine.textContent).toContain(mutedLine.textContent?.replace('没有回复 · ', ''));
    expect(mutedLine.textContent).toBe('没有回复 · 模型服务暂时限流');
    expect(latestLine.textContent).toContain('模型服务暂时限流，稍后重试');
    expect(latestLine.textContent).toContain('同样的问题已连续出现 2 次。');
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('真实中文限流串经 classifyAgentError + projectTurns + AgentErrorPresentation：连续 5 次渲染 4 行灰字 + 1 行带「同样的问题已连续出现 5 次。」的重试灰字行，单次失败字节级不变', () => {
    const chinesePhrases = [
      '您的账户已达到速率限制，请您控制请求频率',
      '请求过于频繁',
      '限制请求频率',
      '您的账户已达到速率限制，请您控制请求频率',
      '您的账户已达到速率限制，请您控制请求频率',
    ];
    const classified = chinesePhrases.map((m) => classifyAgentError({ error: m }));
    for (const meta of classified) {
      expect(meta?.category).toBe('rate_limited');
    }

    const singleHtml = render(
      <AgentErrorPresentation
        error={classified[0]!}
        messageId="single-assistant"
        sessionId="session-1"
      />,
    ).container.innerHTML;
    cleanup();
    const singleWithRun1Html = render(
      <AgentErrorPresentation
        error={classified[0]!}
        messageId="single-assistant"
        sessionId="session-1"
        run={{ runLength: 1, latest: true }}
      />,
    ).container.innerHTML;
    expect(singleWithRun1Html).toBe(singleHtml);
    expect(singleHtml).not.toContain('连续');
    cleanup();

    const messages = classified.flatMap((meta, i) => [
      { id: `u-${i + 1}`, role: 'user' as const, content: `尝试 ${i + 1}`, timestamp: (i + 1) * 100 },
      {
        id: `a-${i + 1}`,
        role: 'assistant' as const,
        content: '',
        timestamp: (i + 1) * 100 + 50,
        metadata: { agentError: meta! },
      },
    ]);

    const errorNodes = projectTurns(messages, 'session-1', false)
      .turns.flatMap((turn) => turn.nodes)
      .filter((n) => n.metadata?.agentError);
    expect(errorNodes).toHaveLength(5);

    render(
      <div>
        {errorNodes.map((node) => (
          <AgentErrorPresentation
            key={node.id}
            error={node.metadata!.agentError!}
            messageId={node.messageId ?? node.id}
            sessionId="session-1"
            run={node.agentErrorRun}
          />
        ))}
      </div>,
    );

    const mutedLines = screen.getAllByTestId('agent-error-muted-line');
    expect(mutedLines).toHaveLength(4);
    for (const line of mutedLines) {
      expect(line.textContent).toBe('没有回复 · 模型服务暂时限流');
    }

    const retryLines = screen.getAllByTestId('rate-limited-error-line');
    expect(retryLines).toHaveLength(1);
    expect(retryLines[0].textContent).toContain('模型服务暂时限流，稍后重试');
    expect(retryLines[0].textContent).toContain('重试');
    expect(retryLines[0].textContent).toContain('同样的问题已连续出现 5 次。');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('后台状态轮重投影不会累积错误节点：3 次失败后只保留 1 条可重试限流提示', () => {
    const error = classifyAgentError({ error: '您的账户已达到速率限制，请您控制请求频率' })!;
    const messages: Message[] = [1, 2, 3].flatMap((i) => [
      { id: `retry-${i}`, role: 'user', content: `第 ${i} 次尝试：请重试后台浏览器任务并告诉我页面标题`, timestamp: i * 100 },
      {
        id: `status-${i}`, role: 'assistant', content: '', timestamp: i * 100 + 1,
        thinking: '查看后台任务状态',
        toolCalls: [{ id: `call-${i}`, name: 'task_status', arguments: {} }],
        contentParts: [{ type: 'tool_call', toolCallId: `call-${i}` }],
        metadata: { agentError: error },
      },
    ]);
    const renderProjection = () => (
      <div>
        {projectTurns(messages, 'session-1', false).turns.flatMap((turn) => turn.nodes)
          .filter((node) => node.type === 'assistant_text').map((node) => (
            <div key={node.id}>
              {node.thinking}
              {node.metadata?.agentError && (
                <AgentErrorPresentation
                  error={node.metadata.agentError}
                  messageId={node.messageId!}
                  sessionId="session-1"
                  run={node.agentErrorRun}
                />
              )}
            </div>
          ))}
      </div>
    );
    const send = vi.fn().mockResolvedValue(undefined);
    useMessageActionStore.getState().register(send, () => messages);
    const view = render(renderProjection());
    for (let poll = 0; poll < 23; poll += 1) view.rerender(renderProjection());
    expect(screen.getAllByTestId('agent-error-muted-line')).toHaveLength(2);
    expect(screen.getAllByTestId('rate-limited-error-line')).toHaveLength(1);
    expect(screen.getByTestId('rate-limited-error-line').textContent).toContain('同样的问题已连续出现 3 次。');
    expect(screen.getByTestId('rate-limited-error-line').textContent).toContain('模型服务暂时限流，稍后重试');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(send).toHaveBeenCalledWith('第 3 次尝试：请重试后台浏览器任务并告诉我页面标题');
  });

  it('generic HTTP 503 names the temporary model service error', () => {
    renderCard(makeError({ category: 'generic', httpStatus: 503, rawMessage: 'Service Unavailable' }));
    const card = screen.getByRole('alert');
    expect(card.textContent).toContain('模型服务暂时出错（503）');
    expect(card.textContent).toContain('这不是你的操作造成的');
    expect(card.textContent).not.toContain('请重试一次');
  });

  it('generic 卡仅当 rawMessage 为脱敏后可读同语种短句时显示「服务商返回：「…」」，堆栈/JSON/URL/token/超长/异语种均不显示', () => {
    renderCard(makeError({
      category: 'generic',
      rawMessage: '当前区域算力维护中，请稍后再试',
    }));
    expect(screen.getByRole('alert').textContent).not.toContain(zh.agentError.categories.generic.suggestion);
    const reasonEl = screen.getByTestId('agent-error-provider-reason');
    expect(reasonEl.textContent).toBe('服务商返回：「当前区域算力维护中，请稍后再试」');
    cleanup();

    const hiddenCases: Array<{ label: string; rawMessage: string; lang?: 'zh' | 'en' }> = [
      { label: 'english stack trace', rawMessage: 'Error: boom at Object.<anonymous> (/app/index.js:12:34)' },
      { label: 'multiline text', rawMessage: '第一行错误\n第二行堆栈' },
      { label: 'json body', rawMessage: '{"error":{"message":"上游服务异常"}}' },
      { label: 'url included', rawMessage: '服务异常，详情见 https://status.example.com/incident' },
      { label: 'over 80 chars', rawMessage: '这是一段非常漫长的服务商报错说明文字，用来验证超过八十个字符上限时不会原样塞进通用失败卡片的正文区域里避免撑爆版面或者泄露大段机器拼接日志内容以及更多额外字数验证' },
      { label: 'key-like token (sk-...)', rawMessage: '鉴权异常 sk-proj-1234567890abcdefghijklmnop 请核对' },
      { label: 'request id token', rawMessage: '调用失败 req_1234567890abcdef 请联系客服' },
      { label: 'wrong language (en in zh UI)', rawMessage: 'Upstream gateway temporarily unavailable' },
      { label: 'wrong language (zh in en UI)', rawMessage: '当前区域算力维护中，请稍后再试', lang: 'en' },
    ];

    for (const { label, rawMessage, lang = 'zh' } of hiddenCases) {
      expect(extractReadableProviderReason(rawMessage, lang), label).toBeNull();
      if (lang === 'zh') {
        renderCard(makeError({ category: 'generic', rawMessage }));
        expect(screen.queryByTestId('agent-error-provider-reason'), label).toBeNull();
        cleanup();
      }
    }

    expect(extractReadableProviderReason('Upstream service is temporarily under maintenance', 'en'))
      .toBe('Upstream service is temporarily under maintenance');

    // 非 generic 类别即使有可读中文短句也不额外显示「服务商返回」行
    renderCard(makeError({
      category: 'network',
      rawMessage: '当前区域算力维护中，请稍后再试',
    }));
    expect(screen.queryByTestId('agent-error-provider-reason')).toBeNull();
  });

  it('灰字行与连续次数句的 en 词条齐全', () => {
    expect(en.agentError.mutedLine).toBe('No reply · {reason}');
    expect(en.agentError.repeat.noRetry.other).toContain('{n}');
    expect(en.agentError.repeat.noRetry.one).toContain('{n}');
    // 给下一步、不怪用户（N-FIX-AGENT-ERROR-CARD-STICKS-TO-LATER-TURNS）
    expect(en.agentError.repeat.noRetry.other).toContain('Switch to another model');
    expect(en.agentError.repeat.noRetry.other).not.toMatch(/will not fix|won't fix/);
    expect(en.agentError.repeat.retryable.other).not.toContain('resending will not fix');
    expect(en.agentError.shortReasons.auth).toBe('account authorization failed');
    expect(en.agentError.categories.auth.suggestion).toBe('The key may be wrong or expired, or the quota may be used up.');
    expect(en.agentError.actions.switchModel).toBe('Switch model');
    expect(en.agentError.actions.checkAccount).toBe('Check account');
  });

  it('短原因查表行为：未知类回落 generic', () => {
    render(
      <AgentErrorPresentation
        error={makeError({ category: 'nope' as AgentErrorMetadata['category'] })}
        messageId="assistant-1"
        sessionId="session-1"
        run={{ runLength: 2, latest: false }}
      />,
    );
    expect(screen.getByTestId('agent-error-muted-line').textContent).toBe('没有回复 · 运行失败');
  });
});

// 自定义服务商：卡片上只显示名字（未命名走本地化兜底名），复制的错误报告写成「名字 (id)」方便对上配置。
describe('AgentErrorCard 自定义服务商名字', () => {
  beforeEach(() => {
    mocks.writeText.mockReset().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: mocks.writeText } });
    useSessionStore.setState({ runningSessionIds: new Set() });
  });

  afterEach(() => {
    cleanup();
    i18nState.language = 'zh';
    useAppStore.setState({ developerMode: false, providerDisplayNames: {} });
  });

  it.each([
    ['zh', 'custom-provider', undefined, '自定义模型服务'],
    ['zh', 'custom-provider-2', undefined, '自定义模型服务 2'],
    ['zh', 'custom-provider', '公司内网', '公司内网'],
    ['en', 'custom-provider', undefined, 'Custom provider'],
    ['en', 'custom-provider-2', undefined, 'Custom provider 2'],
    ['en', 'custom-provider', '公司内网', '公司内网'],
  ] as const)('%s：%s（%s）卡片服务商行显示名字，复制报告带 id', async (language, provider, displayName, label) => {
    i18nState.language = language;
    useAppStore.setState({ developerMode: true, providerDisplayNames: displayName ? { [provider]: displayName } : {} });
    const t = language === 'en' ? en : zh;
    renderCard(makeError({ provider, modelId: 'relay-model' }));

    expect(screen.getByText(`${t.agentError.details.provider} ${label}`)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).not.toMatch(/custom-/i);

    fireEvent.click(screen.getByRole('button', { name: t.agentError.actions.copyReport }));
    await waitFor(() => expect(mocks.writeText).toHaveBeenCalledTimes(1));
    expect(mocks.writeText.mock.calls[0][0]).toContain(`${t.agentError.report.model}: ${label} (${provider}) / relay-model`);
  });
});
