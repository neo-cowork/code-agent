// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TraceNode } from '@shared/contract/trace';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const io = vi.hoisted(() => ({ getExecutionForSession: vi.fn(), getEventDecisions: vi.fn() }));
vi.mock('../../../src/renderer/services/cronClient', () => ({ cronClient: io, default: io }));

const reason = '或在观察记录里手动确认发送。';
const node: TraceNode = {
  type: 'assistant_text', id: 'automation:execution:run-automation', messageId: 'automation:execution:run',
  timestamp: 1, content: `自动化未完成：Weekly receipt\n定时任务未完成。 ${reason}\n结果在单独的会话里。\n下次运行：Monday`,
  metadata: { automation: {
    automationId: 'cron:job', automationType: 'cron', event: 'completed', sourceSessionId: 'source',
    sourceRefId: 'job', resultSessionId: 'result', title: 'Weekly receipt',
  } },
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it.each(['zh', 'en'] as const)('projects the old source receipt only for its own interception (%s)', async (language) => {
  useAppStore.setState({ language });
  io.getExecutionForSession.mockResolvedValue({ id: 'run', jobId: 'job', sessionId: 'result', status: 'completed' });
  io.getEventDecisions.mockResolvedValue([{ jobId: 'job', runId: 'run', kind: 'action', decision: 'would_act' }]);
  const view = render(<TraceNodeRenderer node={node} sessionId="source" />);
  expect(view.container.textContent).not.toContain(reason);
  await screen.findByText(language === 'zh' ? /动作已记录，未发送/ : /Action recorded and left unsent/);
  expect(view.container.textContent).toContain('Monday');
  expect(view.container.textContent).not.toContain(reason);
  expect(io.getExecutionForSession).toHaveBeenCalledWith('job', 'result');
  view.rerender(<TraceNodeRenderer node={{ ...node, messageId: 'automation:execution:other' }} sessionId="source" />);
  await screen.findByText(/手动确认发送/);
  expect(view.container.textContent).not.toMatch(/动作已记录|Action recorded/);
});
