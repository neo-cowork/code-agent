// @vitest-environment jsdom
// ============================================================================
// N-FIX-COMMAND-CENTER-SURFACE-NO-SELFWAKE-TOOLS：自唤醒审批卡说人话。
// 修前是通用兜底卡：「需要你确认 / 允许进行以下操作？」，展开后两行都叫「详情」，露 PT2H /
// 2026-12-05T09:00:00-08:00，wake_on 不写等哪个自动化。这里走宿主 ConfirmationGate.buildPreview
// 造请求、渲染整张 PermissionCard（中英文），点开「更多选项与详情」后核对全文。
// ============================================================================
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PermissionRequest } from '../../../src/shared/contract';
import { ConfirmationGate } from '../../../src/host/agent/confirmationGate';
import { describeApproval } from '../../../src/renderer/components/PermissionDialog/describeApproval';
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const state = vi.hoisted(() => ({
  request: null as PermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
}));

// 宿主按 job_id 只读查自动化名：只认这一条，其余查不到。
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      prepare: () => ({ get: (id: string) => (id === 'job-sales-export' ? { name: '每日销售导出' } : undefined) }),
    }),
  }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: state.language === 'en' ? en : zh, language: state.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: state.request,
    pendingPermissionSessionId: 'session-current',
    setPendingPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: 'session-current' }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: (selector: (value: { sendPrompt: ReturnType<typeof vi.fn> }) => unknown) =>
    selector({ sendPrompt: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';

afterEach(() => {
  cleanup();
  state.request = null;
  state.language = 'zh';
});

const REASON = '回来后把周销售汇总的环比分析补完';
const AT = '2026-12-05T09:00:00-08:00';
// 卡上不该出现的内部名、原始时间写法与通用兜底标签
const LEAKS = ['详情', 'Details', 'PT2H', 'sleep_until', 'wake_on', 'T09:00', '-08:00', 'job-sales-export', '执行工具', '允许进行以下操作'];

/** 与 toolExecutor 同形：details 带整份模型参数 + 宿主预览 + 用户原话。 */
function hostShaped(tool: string, params: Record<string, unknown>): PermissionRequest {
  return {
    id: `req-${tool}`, sessionId: 'session-current', tool, type: 'file_write', timestamp: 1,
    details: {
      ...params,
      preview: new ConfirmationGate().buildPreview(tool, params),
      userRequest: { text: '我要出门开会了，晚些时候叫我回来继续', truncated: false },
    },
  } as PermissionRequest;
}

/** 渲染整张卡、点开「更多选项与详情」，返回展开后的全文。 */
function expandedCardText(request: PermissionRequest, language: 'zh' | 'en'): string {
  state.language = language;
  state.request = request;
  const { container } = render(<PermissionCard />);
  const t = language === 'zh' ? zh : en;
  fireEvent.click(screen.getByRole('button', { name: t.decisionCard.permission.moreOptionsDetails }));
  return container.textContent ?? '';
}

describe.each(['zh', 'en'] as const)('自唤醒审批卡（%s）', (language) => {
  const t = language === 'zh' ? zh : en;
  const s = t.decisionCard.permission.selfWake;

  it('sleep_until 绝对时间：问句给本地时间，卡面说清再发消息会取消，详情只有「回来后要做的事」', () => {
    const request = hostShaped('sleep_until', { until: AT, reason: REASON });
    const when = formatDateTime(Date.parse(AT), language);
    expect(describeApproval(request, t, language)).toMatchObject({
      kind: 'self_wake',
      title: s.titleTime,
      question: s.questionAt.replace('{when}', when),
      consequence: s.consequenceTime,
    });
    const text = expandedCardText(request, language);
    for (const expected of [s.titleTime, s.questionAt.replace('{when}', when), s.consequenceTime, s.reasonLabel, REASON]) {
      expect(text).toContain(expected);
    }
    for (const leak of LEAKS) expect(text, leak).not.toContain(leak);
  });

  it('sleep_until 时长 PT2H：问句说「2 小时后」，不露 PT2H', () => {
    const request = hostShaped('sleep_until', { until: 'PT2H', reason: REASON });
    const twoHours = t.toolStepHumanize.selfWakeDurationUnits.hour.other.replace('{n}', '2');
    const question = s.questionIn.replace('{when}', twoHours);
    expect(describeApproval(request, t, language).question).toBe(question);
    const text = expandedCardText(request, language);
    expect(text).toContain(question);
    for (const leak of LEAKS) expect(text, leak).not.toContain(leak);
  });

  it('wake_on：宿主按 id 查到名字，卡上写自动化名，不写 id；说明再发消息不会取消', () => {
    const request = hostShaped('wake_on', { job_id: 'job-sales-export', reason: REASON });
    const question = s.questionJob.replace('{automation}', '每日销售导出');
    expect(describeApproval(request, t, language)).toMatchObject({
      kind: 'self_wake', title: s.titleJob, question, consequence: s.consequenceAutomation,
    });
    const text = expandedCardText(request, language);
    for (const expected of [question, s.consequenceAutomation, s.automationLabel, s.reasonLabel, REASON]) {
      expect(text).toContain(expected);
    }
    for (const leak of LEAKS) expect(text, leak).not.toContain(leak);
  });

  it('wake_on 查不到名字：说「这个自动化」，仍不露 id', () => {
    const request = hostShaped('wake_on', { job_id: 'job-unknown-1', reason: REASON });
    expect(describeApproval(request, t, language).question).toBe(s.questionJobUnnamed);
    const text = expandedCardText(request, language);
    expect(text).not.toContain('job-unknown-1');
    for (const leak of LEAKS) expect(text, leak).not.toContain(leak);
  });

  it('wake_on_event：问句带自动化名，说明再发消息不会取消', () => {
    const request = hostShaped('wake_on_event', { event: '每日销售导出', reason: REASON });
    const question = s.questionEvent.replace('{event}', '每日销售导出');
    expect(describeApproval(request, t, language)).toMatchObject({
      kind: 'self_wake', title: s.titleEvent, question, consequence: s.consequenceAutomation,
    });
    const text = expandedCardText(request, language);
    for (const expected of [question, s.consequenceAutomation, s.reasonLabel, REASON]) expect(text).toContain(expected);
    for (const leak of LEAKS) expect(text, leak).not.toContain(leak);
  });
});
