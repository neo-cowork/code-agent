// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { CronRunMessageFrame } from '../../../src/renderer/components/features/chat/MessageBubble/CronRunMessageFrame';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

const source = '<cron_summary>Weekly report\nartifact: notes.md\nartifact: summary.md\n</cron_summary>';
function showRun(sourceRunId?: string): void {
  useSessionStore.setState({ currentSessionId: 'run', sessions: [{
    id: 'run', title: '[Schedule] Weekly report', workingDirectory: '/workspace',
    origin: { kind: 'cron', id: 'job' }, sourceRunId,
  } as SessionWithMeta] });
}
afterEach(() => {
  cleanup();
  useSessionStore.setState({ currentSessionId: null, sessions: [] });
  useCronStore.setState({ executionsByJobId: {} });
});
describe('cron summary artifacts use host settlement', () => {
  it('shows only the settled output even when the raw model summary lists input notes', () => {
    showRun('execution');
    useCronStore.setState({ executionsByJobId: { job: [{
      id: 'execution', jobId: 'job', status: 'completed', scheduledAt: 1, retryAttempt: 0,
      result: { digest: { artifacts: ['summary.md'] } },
    }] } });
    render(<CronRunMessageFrame sessionId="run" source={source} renderSlice={(text) => text} />);
    expect(screen.getByTestId('cron-run-summary').textContent).toContain('summary.md');
    expect(screen.getByTestId('cron-run-summary').textContent).not.toContain('notes.md');
  });
  it('does not briefly expose unvalidated model artifacts while settlement is loading', async () => {
    showRun('execution');
    render(<CronRunMessageFrame sessionId="run" source={source} renderSlice={(text) => text} />);
    expect(screen.queryByTestId('cron-artifact-open')).toBeNull();
    expect(await screen.findByText('Weekly report')).toBeTruthy();
  });
  it('retains historical message artifacts without a linked execution', () => {
    showRun();
    render(<CronRunMessageFrame sessionId="run" source={source} renderSlice={(text) => text} />);
    expect(screen.getByTestId('cron-run-summary').textContent).toContain('notes.md');
    expect(screen.getByTestId('cron-run-summary').textContent).toContain('summary.md');
  });
  it.each([
    ['run outside the loaded execution window', [{ id: 'other', jobId: 'job', status: 'completed', scheduledAt: 1, retryAttempt: 0 }]],
    ['run without a stored digest', [{ id: 'execution', jobId: 'job', status: 'failed', scheduledAt: 1, retryAttempt: 0 }]],
  ])('falls back to message artifacts for a %s', (_name, executions) => {
    showRun('execution');
    useCronStore.setState({ executionsByJobId: { job: executions as never } });
    render(<CronRunMessageFrame sessionId="run" source={source} renderSlice={(text) => text} />);
    expect(screen.getByTestId('cron-run-summary').textContent).toContain('notes.md');
    expect(screen.getByTestId('cron-run-summary').textContent).toContain('summary.md');
  });
  it('keeps files made after a late approval off the report from before it', async () => {
    const earlier = '没有保存成功。\n\n<cron_summary>本次没有生成任何文件。\n</cron_summary>';
    const latest = '做完了。\n\n<cron_summary>任务全部完成。\nartifact: digest.md\n</cron_summary>';
    showRun('execution');
    const settle = (result: Record<string, unknown>) => useCronStore.setState({ executionsByJobId: { job: [{
      id: 'execution', jobId: 'job', status: 'completed', scheduledAt: 1, retryAttempt: 0, result,
    }] } });
    const expectCards = async (sources: string[], expected: unknown[]) => {
      cleanup();
      render(<>{sources.map((item) => <CronRunMessageFrame key={item} sessionId="run" source={item} renderSlice={(text) => text} />)}</>);
      await waitFor(() => expect(screen.getAllByTestId('cron-run-summary').map((card) => card.textContent)).toEqual(expected));
    };

    settle({ digest: { artifacts: ['digest.md', 'count.txt'] }, continuationReports: [
      { text: earlier, artifacts: [] }, { text: latest, artifacts: ['digest.md', 'count.txt'] },
    ] });
    await expectCards([earlier, latest], [
      '批准前的报告本次没有生成任何文件。', expect.stringMatching(/^本次运行摘要任务全部完成。.*digest\.md.*count\.txt/),
    ]);

    // Stopped before it could report: the old report still must not claim the new file.
    settle({ digest: { artifacts: ['digest.md'], notDone: true }, continuationReports: [{ text: earlier, artifacts: [] }] });
    await expectCards([earlier], ['批准前的报告本次没有生成任何文件。']);

    // Declined: the run has only this one report.
    settle({ digest: { artifacts: ['notes.md'], notDone: true } });
    await expectCards([earlier], [expect.stringMatching(/^本次运行摘要本次没有生成任何文件。.*notes\.md/)]);
  });
});
