// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { parseDelegateSessionReceipt } from '../../../src/renderer/utils/humanizeToolStep';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import type { ToolCall } from '../../../src/shared/contract';

const mocks = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en', tree: vi.fn() }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: mocks.language === 'zh' ? zh : en }) }));
vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({ useAgentTreeSnapshot: (...args: unknown[]) => { mocks.tree(...args); return { snapshot: null }; } }));
vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({ useBackgroundTaskStore: (select: (s: unknown) => unknown) => select({ tasks: [] }) }));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({ useSessionStore: (select: (s: unknown) => unknown) => select({ currentSessionId: 'session' }) }));
vi.mock('../../../src/renderer/stores/appStore', () => ({ useAppStore: (select: (s: unknown) => unknown) => select({ processingSessionIds: new Set(), queuedPermissionRequests: {}, pendingPermissionRequest: null }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const secret = 'delegation_private-fixture';
function tool(payload: Record<string, unknown>, action = 'delegate_existing'): ToolCall {
  return { id: 'call', name: 'delegate_session', arguments: { action, candidateSetId: secret, candidateRef: secret, text: secret }, result: {
    toolCallId: 'call', success: true, output: JSON.stringify({ delegationId: secret, target: 'Q3 报告', status: 'active', queuedAhead: 0, ...payload }),
  } };
}
for (const locale of ['zh', 'en'] as const) {
  describe(`rendered delegation receipt (${locale})`, () => {
    it.each([
      [{}, 'delegate_existing', '已把任务交给「Q3 报告」', 'Sent the task to “Q3 报告”'],
      [{ reused: true }, 'delegate_existing', '已送达过，未重复发送 · 「Q3 报告」', 'Already delivered; not sent again · “Q3 报告”'],
      [{}, 'create_new', '已新建对话「Q3 报告」并交给它', 'Created conversation “Q3 报告” and sent it the task'],
      [{ target: null }, 'delegate_existing', '已把任务交给另一个对话', 'Sent the task to another conversation'],
    ] as const)('shows the receipt card %j / %s', (payload, action, chinese, english) => {
      mocks.language = locale;
      const view = render(<ToolCallDisplay toolCall={tool(payload, action)} index={0} total={1} />);
      const expected = locale === 'zh' ? chinese : english;
      expect(view.getByText(expected)).toBeTruthy();
      expect(view.getByTestId('delegation-receipt')).toBeTruthy();
      expect(view.container.textContent).not.toMatch(/delegation_private-fixture|active|reused|candidateSetId|delegate_session/);
      expect(mocks.tree).toHaveBeenCalledWith('session', false);
    });
    it.each([
      [{ cloudQueuePosition: 3 }, '已排队（第 3 位），轮到会自动开始', 'queued (position 3), starts automatically when its turn comes'],
      [{ awaitingStart: true }, '已送达，等待开始', 'delivered, waiting for it to start'],
    ] as const)('shows pending delivery without completion %j', (payload, chinese, english) => {
      mocks.language = locale;
      const view = render(<ToolCallDisplay toolCall={tool(payload)} index={0} total={1} />);
      const headline = view.getByTestId('delegation-headline').textContent;
      expect(headline).toContain(locale === 'zh' ? chinese : english);
      expect(headline).not.toMatch(/已完成|finished/);
      expect(headline).not.toMatch(/前面还有|ahead/);
      const receipt = { status: 'succeeded', sourceTool: 'delegate_session', createdAt: 1 } as const;
      for (const meta of [undefined, receipt]) {
        view.rerender(<ToolCallDisplay toolCall={tool(payload)} index={0} total={1} receipt={meta} />);
        const row = view.getByTestId('tool-call-row-delegate_session');
        expect(row.textContent).not.toContain('●');
        expect(view.getByTestId('env-waiting-icon')).toBe(
          view.getByRole('img', { name: locale === 'zh' ? '等待开始' : 'Waiting to start' }),
        );
      }
      view.rerender(<ToolCallDisplay toolCall={tool({})} index={0} total={1} receipt={{ ...receipt, status: 'failed' }} />);
      expect(view.getByTestId('tool-call-row-delegate_session').textContent).toContain('✗');
    });
    it('keeps the success dot for plain delivery', () => {
      mocks.language = locale;
      const view = render(<ToolCallDisplay toolCall={tool({})} index={0} total={1} />);
      expect(view.getByTestId('tool-call-row-delegate_session').textContent).toContain('●');
      expect(view.queryByTestId('env-waiting-icon')).toBeNull();
    });
    it('parses one task ahead and shows position two in the card title', () => {
      mocks.language = locale;
      const tc = tool({ cloudQueuePosition: 2, queuedAhead: 1 });
      expect(parseDelegateSessionReceipt(tc.result)).toMatchObject({ cloudQueuePosition: 2, queuedAhead: 1 });
      const view = render(<ToolCallDisplay toolCall={tc} index={0} total={1} />);
      expect(view.getByTestId('delegation-headline').textContent).toContain(locale === 'zh' ? '第 2 位' : 'position 2');
      expect(view.getByTestId('delegation-headline').textContent).toContain(locale === 'zh' ? '前面还有 1 条' : '1 task ahead');
    });
    it.each([0, 2])('shows the matching cloud count for %i tasks ahead', (queuedAhead) => {
      mocks.language = locale;
      const tc = tool({ cloudQueuePosition: queuedAhead + 1, queuedAhead });
      const view = render(<ToolCallDisplay toolCall={tc} index={0} total={1} />);
      expect(view.getByTestId('delegation-headline').textContent).toContain(
        locale === 'zh' ? `前面还有 ${queuedAhead} 条` : `${queuedAhead} tasks ahead`,
      );
    });
    it('routes a single trace receipt through the delegation card', () => {
      mocks.language = locale;
      const tc = tool({ reused: true });
      const node: TraceNode = { id: tc.id, messageId: 'message', type: 'tool_call', content: '', timestamp: 1,
        toolCall: { id: tc.id, name: tc.name, args: tc.arguments, result: tc.result!.output, success: true } };
      const view = render(<ToolStepGroup nodes={[node]} sessionId="session" />);
      expect(view.getByTestId('delegation-receipt')).toBeTruthy();
      expect(view.container.textContent).toContain(locale === 'zh' ? '已送达过，未重复发送 · 「Q3 报告」' : 'Already delivered; not sent again · “Q3 报告”');
      expect(view.container.textContent).not.toMatch(/delegation_private-fixture|active|reused|candidateSetId|delegate_session/);
    });
    it('renders candidate lookup without raw output references', () => {
      mocks.language = locale;
      const tc: ToolCall = { ...tool({}), name: 'list_session_candidates' };
      tc.result!.output = JSON.stringify({ candidateSetId: secret, candidates: [{ candidateRef: secret }] });
      const view = render(<ToolCallDisplay toolCall={tc} index={0} total={1} />);
      expect(view.getByText(locale === 'zh' ? '已查找可委托的对话' : 'Found conversations for delegation')).toBeTruthy();
      expect(view.container.textContent).not.toMatch(/delegation_private-fixture|active|reused|candidateSetId|delegate_session/);
    });
    it('keeps a rejection out of the success card and its code out of the title', () => {
      mocks.language = locale;
      const tc = tool({}); tc.result!.success = false; tc.result!.error = 'invalid_call: Nothing was delegated';
      const view = render(<ToolCallDisplay toolCall={tc} index={0} total={1} />);
      expect(view.queryByTestId('delegation-receipt')).toBeNull();
      const title = view.getByTestId('tool-call-row-delegate_session').textContent;
      expect(title).not.toMatch(/invalid_call|code:/);
    });
  });
}
