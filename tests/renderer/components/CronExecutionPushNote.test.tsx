// @vitest-environment jsdom
// N-FIX-CRON-RESULT-PUSH-SILENT-SKIP：运行详情的「结果推送」中性卡片——不进红色 error 区。
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { invokeDomain: vi.fn() } }));
vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: { listJobs: vi.fn(), getStats: vi.fn(), getExecutions: vi.fn(), getRecentExecutions: vi.fn(), triggerJob: vi.fn() },
}));
const language = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { cronCenterZh, cronCenterEn } = await import('../../../src/renderer/i18n/cronCenter');
  const { cronWakeCadenceZh, cronWakeCadenceEn } = await import('../../../src/renderer/i18n/cronWakeCadence');
  return {
    useI18n: () => ({
      language: language.value,
      t: language.value === 'zh' ? { ...cronCenterZh, ...cronWakeCadenceZh } : { ...cronCenterEn, ...cronWakeCadenceEn },
    }),
  };
});

import type { CronJobExecution } from '@shared/contract';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';

const execution = (o: Partial<CronJobExecution> = {}): CronJobExecution => ({
  id: 'exec-1', jobId: 'job-1', runsOn: 'local', status: 'completed', scheduledAt: 1, retryAttempt: 0, ...o,
});

afterEach(() => { cleanup(); language.value = 'zh'; });

describe('CronExecutionDetail 结果推送卡片', () => {
  it.each([
    ['pushed', '结果已推送'],
    ['delivery-unconfirmed', '送达未确认，请先查看收件会话。'],
    ['duplicate', '内容与上次相同，未重复推送'],
    ['empty-body', '没有可推送的正文，未推送'],
    ['empty-result', '这次运行没有产出结果，未推送'],
    ['observe-mode', '仅观察 · 动作未发送。记录详情暂不可用。'],
    ['quiet-watch-round', '没有新内容，未推送'],
    ['notify-quiet-round', '未达到通知条件，未推送'],
  ] as const)('%s → %s（中性卡片，不在 error 区）', (pushNote, sentence) => {
    render(<CronExecutionDetail execution={execution({ pushNote })} />);
    expect(screen.getByTestId('cron-push-note-sentence').textContent).toBe(sentence);
    expect(screen.getByTestId('cron-push-note-detail').textContent).toContain('结果推送');
    expect(screen.getByTestId('cron-push-note-detail').className).not.toMatch(/red/);
  });

  it('en copy', () => {
    language.value = 'en';
    render(<CronExecutionDetail execution={execution({ pushNote: 'duplicate' })} />);
    expect(screen.getByTestId('cron-push-note-sentence').textContent).toBe('Content identical to the last push; not pushed again');
  });

  it.each([undefined, 'no_delivery_channel'] as const)('keeps the push card hidden for %s', (pushNote) => {
    render(<CronExecutionDetail execution={execution({ pushNote })} />);
    expect(screen.queryByTestId('cron-push-note-detail')).toBeNull();
  });
});

describe('delivery errors in run history', () => {
  const error = '结果推送失败：channel account "offline" is not configured';

  it.each([
    ['zh', '运行已完成，但结果推送失败。', '运行失败'],
    ['en', 'The run completed, but the result could not be sent.', 'The run failed.'],
  ] as const)('%s distinguishes a pre-send error from a failed run', (locale, delivery, failed) => {
    language.value = locale;
    const { rerender } = render(<CronExecutionDetail execution={execution({ error })} />);
    expect(screen.getByTestId('cron-failure-sentence').textContent).toBe(delivery);
    expect(screen.queryByTestId('cron-failure-action')).toBeNull();
    expect(screen.getByTestId('cron-failure-technical').textContent).toContain(error);

    rerender(<CronExecutionDetail execution={execution({ error, pushNote: 'delivery-unconfirmed' })} />);
    expect(screen.queryByTestId('cron-failure-sentence')).toBeNull();
    expect(screen.getByTestId('cron-push-note-sentence').textContent).toBe(
      locale === 'zh' ? '送达未确认，请先查看收件会话。' : 'Delivery unconfirmed. Check the receiving conversation.',
    );

    rerender(<CronExecutionDetail execution={execution({ status: 'failed', error })} />);
    expect(screen.getByTestId('cron-failure-sentence').textContent).toBe(failed);

    rerender(<CronExecutionDetail execution={execution({ status: 'failed', error: 'exit 1\n' + error })} />);
    expect(screen.getByTestId('cron-failure-sentence').textContent).toBe(failed);
  });
});
