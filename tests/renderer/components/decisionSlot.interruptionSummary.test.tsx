// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { Message, PermissionRequest, StreamRecoverySnapshot } from '../../../src/shared/contract';

// N-FIX-STREAM-INTERRUPTED-DECISION-RAW-PROMPT-AND-CAPS：停掉回复后输入框上方的「继续 / 放弃」条
// 按「有没有工具调用 × 上方有没有已写出的正文」选句，不回显用户原话，英文结果词在句中小写。
// 夹具取自 dogfood 复现：用户让 Neo 列 100 个下午茶点子，列到一半点了停止。

const PROMPT = 'start with 「茶歇暂停复现甲」 and list 100 afternoon-tea ideas';
const PARTIAL_TEA_LIST = '茶歇暂停复现甲\n\n1. 抹茶红豆司康\n2. 柠檬磅蛋糕\n3. 伯爵茶曲奇\n4. 桂花';
const WRITE_REPORT = { id: 'write-tea', name: 'Write', arguments: '{"file_path":"/workspace/report.md","content":"# 下午茶清单"}' };
const SECOND_STEP = { id: 'bash-tea', name: 'Bash', arguments: '{"command":"ls"}' };

interface BarCase {
  name: string;
  snapshot: Pick<StreamRecoverySnapshot, 'turnId' | 'content' | 'reasoning' | 'toolCalls' | 'interruptionReason'>;
  zh: string;
  en: string;
}

const CASES: BarCase[] = [
  {
    name: 'no tool call + partial reply above',
    snapshot: { turnId: 'tea-partial', content: PARTIAL_TEA_LIST, reasoning: '先列甜点，再列咸点', toolCalls: [], interruptionReason: 'user' },
    zh: '上次回复已取消，已写出的部分保留在上方，可以继续',
    en: 'The last reply was cancelled partway; what it wrote is above. You can continue',
  },
  {
    name: 'no tool call + nothing written yet (reasoning only counts as none)',
    snapshot: { turnId: 'tea-empty', content: ' \n', reasoning: '用户要 100 个下午茶点子', toolCalls: [], interruptionReason: 'app-restart' },
    zh: '上次回复已中断，还没写出内容，可以继续',
    en: 'The last reply was interrupted before it wrote anything; you can continue',
  },
  {
    name: 'no tool call + cancellation marker is not reply text',
    snapshot: { turnId: 'tea-marker', content: '[cancelled]', reasoning: '', toolCalls: [], interruptionReason: 'user' },
    zh: '上次回复已取消，还没写出内容，可以继续',
    en: 'The last reply was cancelled before it wrote anything; you can continue',
  },
  {
    name: 'tool call + partial reply above',
    snapshot: { turnId: 'tea-tool-partial', content: PARTIAL_TEA_LIST, reasoning: '', toolCalls: [WRITE_REPORT, SECOND_STEP], interruptionReason: 'user' },
    zh: '上次回复已取消，写入 report.md 未执行，另有 1 个步骤，已写出的部分保留在上方',
    en: 'The last reply was cancelled; Write report.md was not executed, plus 1 more step; what it wrote is above',
  },
  {
    name: 'tool call + nothing written yet',
    snapshot: { turnId: 'tea-tool-empty', content: '', reasoning: '', toolCalls: [WRITE_REPORT], interruptionReason: 'stream-break' },
    zh: '上次回复已中断，写入 report.md 未执行',
    en: 'The last reply was interrupted; Write report.md was not executed',
  },
];

const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const storeState = vi.hoisted(() => ({
  pendingPermissionRequest: null as PermissionRequest | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, PermissionRequest[]>,
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: i18nState.language === 'en' ? en : zh, language: i18nState.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector?: (state: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: { currentSessionId: string | null; messages: Message[]; sessions: never[] }) => unknown) => (
      selector({ currentSessionId: 'session-tea', messages: [], sessions: [] })
    ),
    { getState: () => ({ currentSessionId: 'session-tea', messages: [], sessions: [] }) },
  ),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
// 代理行成员数据会顺带读一次 swarm 账本，与中断条无关
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: () => Promise.resolve([]) },
  ipcService: { invoke: () => Promise.resolve([]), on: () => () => {} },
}));

import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';

function renderBar(barCase: BarCase): HTMLElement {
  const snapshot: StreamRecoverySnapshot = {
    sessionId: 'session-tea',
    estimatedTokens: 40,
    timestamp: 1,
    isFinal: false,
    streamStatus: 'incomplete',
    stableForExecution: false,
    incompleteToolCallIds: [],
    ...barCase.snapshot,
  };
  const retryMessage: Message = { id: 'user-tea', role: 'user', content: PROMPT, timestamp: 0 };
  render(<DecisionSlot streamInterruption={{ snapshot, retryMessage, onContinue: vi.fn().mockResolvedValue(true) }} />);
  return screen.getByTestId('stream-interruption-decision');
}

describe.each(['zh', 'en'] as const)('DecisionSlot interrupted-reply bar (%s)', (language) => {
  beforeEach(() => {
    i18nState.language = language;
    window.localStorage.clear();
  });
  afterEach(() => cleanup());

  it.each(CASES)('$name', (barCase) => {
    const row = renderBar(barCase);

    expect(within(row).getByText(barCase[language])).toBeTruthy();
    const text = row.textContent ?? '';
    expect(text).not.toContain(PROMPT);
    expect(text).not.toContain('茶歇暂停复现甲');
    expect(text).not.toContain('afternoon-tea');
    expect(text).not.toMatch(/Cancelled|Interrupted/u);
    if (barCase.snapshot.toolCalls.length === 0) {
      expect(text).not.toMatch(/未执行|not executed/u);
    }
  });
});
