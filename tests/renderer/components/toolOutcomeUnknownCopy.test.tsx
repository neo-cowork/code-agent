// @vitest-environment jsdom
// 群回复没等到结果时的界面文案：结果取自真实的 reply_to_event 处理器和外层看门狗，
// 再交给真实工具卡渲染。两条路径都不能写成失败、不能催用户重试，也不能露出给模型的英文指引。
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall, ToolResult } from '../../../src/shared/contract';
import type { ToolContext } from '../../../src/host/protocol/tools';
import { createToolExecutionWatchdog } from '../../../src/host/agent/runtime/toolExecutionTimeout';
import { bindEventReplySession } from '../../../src/host/tools/eventReplySession';
import { replyToEventModule } from '../../../src/host/tools/modules/cronEvent/replyToEvent';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { buildToolErrorActions } from '../../../src/renderer/utils/toolExecutionPresentation';

const ui = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    sendMessage: vi.fn().mockResolvedValue({ success: false, outcomeUnknown: true, error: 'Feishu delivery outcome uncertain after a lost response' }),
  }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: ui.language === 'zh' ? zh : en, language: ui.language }),
}));

import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { ToolHeader } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolHeader';

async function handlerTimeout(): Promise<Omit<ToolResult, 'toolCallId'>> {
  const unbind = bindEventReplySession('uncertain-copy', 'acc-1', [{ eventId: 'om_1', chatId: 'oc_group', chatName: '周报群' }]);
  try {
    const handler = await replyToEventModule.createHandler();
    const result = await handler.execute(
      { text: '周报已收到' },
      { sessionId: 'uncertain-copy', abortSignal: new AbortController().signal } as ToolContext,
      vi.fn(),
    );
    if (result.ok) throw new Error('expected an uncertain result');
    // 与 ProtocolToolResolver.execute 的失败出口同形
    return { success: false, error: result.error, userMessage: result.userMessage, metadata: { code: result.code, ...result.meta } };
  } finally {
    unbind();
  }
}

async function watchdogTimeout(): Promise<Omit<ToolResult, 'toolCallId'>> {
  vi.useFakeTimers();
  const watchdog = createToolExecutionWatchdog({
    toolCallId: 'reply-1', toolName: 'reply_to_event', startedAt: Date.now(), onEvent: vi.fn(), onTimeoutWarn: vi.fn(),
  });
  const pending = watchdog.awaitExecution(new Promise<Omit<ToolResult, 'toolCallId'>>(() => undefined), vi.fn());
  await vi.advanceTimersByTimeAsync(130_000);
  const result = await pending;
  watchdog.stop();
  vi.useRealTimers();
  return result;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('uncertain reply_to_event copy', () => {
  it.each([
    ['handler', 'zh', handlerTimeout], ['handler', 'en', handlerTimeout],
    ['watchdog', 'zh', watchdogTimeout], ['watchdog', 'en', watchdogTimeout],
  ] as const)('%s timeout in the %s UI asks to check first instead of reporting a failure', async (_path, language, produce) => {
    ui.language = language;
    const t = language === 'zh' ? zh : en;
    const toolCall: ToolCall = {
      id: 'reply-1', name: 'reply_to_event', arguments: { text: '周报已收到' },
      result: { toolCallId: 'reply-1', ...await produce() },
    };

    const header = render(<ToolHeader toolCall={toolCall} status="error" />).container.textContent;
    const details = render(<ToolDetails toolCall={toolCall} />).container.textContent;

    expect(header).toContain(t.toolStepHumanize.eventReplyUnconfirmed);
    for (const text of [header, details]) {
      expect(text).toContain(t.toolErrors.outcomeUnknown);
      expect(text).not.toContain(t.toolStepHumanize.eventReply.failed);
      expect(text).not.toContain(t.outcomeWords['failed-tool'].timeline.label);
      expect(text).not.toContain(t.toolErrors.timeout.detail);
      expect(text).not.toMatch(/Do not blindly resend|timed out after \d+ms/);
    }
    expect(buildToolErrorActions(toolCall, 'message', t).errorText).toBe(t.toolErrors.outcomeUnknown);
  });
});
