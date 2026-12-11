// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CronReviewDigest } from '../../../../src/renderer/components/features/cron/CronReviewDigest';
import { useAppStore } from '../../../../src/renderer/stores/appStore';

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

type Digest = React.ComponentProps<typeof CronReviewDigest>['digest'];

// N-FIX-CRON-DIGEST-STRIP-OUTCOME-DONE：修复前的构建把模型多写的 outcome: done 机器行一起存进了
// 待过目摘要，这些已落库的记录在读取时也要把它藏掉。
describe('CronReviewDigest with a digest persisted by an earlier build', () => {
  const reason = '本周五借还登记已核对，无逾期设备。';

  it.each([
    ['summaryText', { artifactCount: 0, summaryLine: reason, summaryText: `${reason}\noutcome: done` }, reason],
    ['summaryLine of an older record', { artifactCount: 0, summaryLine: `${reason}\n  OuTcOmE : DoNe ` }, reason],
    ['summaryText with the line between two sentences', { artifactCount: 0, summaryLine: reason, summaryText: `${reason}\nOUTCOME: DONE\n登记表已更新。` }, `${reason}\n登记表已更新。`],
  ] satisfies Array<[string, Digest, string]>)('hides the bare outcome: done line persisted in %s', (_field, digest, shown) => {
    render(<CronReviewDigest digest={digest} />);
    const card = screen.getByTestId('automation-review-digest');
    expect(screen.getByTestId('automation-review-summary').textContent).toBe(`· ${shown}`);
    expect(card.textContent).not.toMatch(/outcome/i);
    fireEvent.click(screen.getByTestId('automation-review-summary-toggle'));
    expect(screen.getByTestId('automation-review-summary').textContent).toBe(`· ${shown}`);
  });

  it.each([['zh', '0 个产物'], ['en', '0 artifacts']] as const)('%s: shows only the artifact line when the machine line is all the summary has', (language, label) => {
    useAppStore.setState({ language });
    render(<CronReviewDigest digest={{ artifactCount: 0, summaryLine: 'outcome: done', summaryText: 'outcome: done' }} />);
    expect(screen.queryByTestId('automation-review-summary')).toBeNull();
    expect(screen.queryByTestId('automation-review-summary-toggle')).toBeNull();
    expect(screen.getByTestId('automation-review-digest').textContent).toBe(label);
  });

  it('keeps outcome wording that belongs to a sentence', () => {
    render(<CronReviewDigest digest={{ artifactCount: 0, summaryLine: reason, summaryText: `${reason}\noutcome: done 已写入台账。` }} />);
    expect(screen.getByTestId('automation-review-summary').textContent).toBe(`· ${reason}\noutcome: done 已写入台账。`);
  });
});
