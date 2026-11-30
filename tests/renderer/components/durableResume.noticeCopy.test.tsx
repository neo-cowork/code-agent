// @vitest-environment jsdom
// N-FIX-RESUMED-RUN-WAITING-ANSWER-NO-CARD-REST1-RESUME-COPY：崩溃自动续跑那条内联提示换成
// 平实话（「接着上次中断的地方继续 · 这一轮用量是估算的」），不再像客服告警说成本/额度。
// 装配镜像 ChatView 的接线（同 durableResume.stoppedNotice.test.tsx 的 ParkedRow 先例）。
import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(async () => undefined), invokeDomain: vi.fn(async () => undefined) },
  invoke: vi.fn(async () => undefined),
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { DurableResumeNotice } from '../../../src/renderer/components/features/chat/durableResume';
import { useI18n } from '../../../src/renderer/hooks/useI18n';

const ZH = '正在接着上次中断的地方继续 · 这一轮的用量是估算的';
const EN = 'Continuing from where it was interrupted · usage for this turn is estimated';
const NOTICE = 'durable-resume-notice';

function ResumeRow({ resume }: { resume: { mode: string; canContinue: boolean } | undefined }) {
  const { t } = useI18n();
  return (
    <>
      {resume?.mode === 'auto-resuming' && <DurableResumeNotice text={t.chat.durableResumeNotice} />}
      {resume?.mode === 'queued' && <DurableResumeNotice text={t.chat.durableResumeQueuedNotice} />}
    </>
  );
}

describe('durable auto-resume notice copy', () => {
  beforeEach(() => {
    useSessionStore.setState({ loadSessions: vi.fn(async () => undefined) } as never);
    useAppStore.setState({ language: 'zh' } as never);
  });

  it('① zh locale renders the approved zh sentence verbatim, with no cost/quota warning words', () => {
    render(<ResumeRow resume={{ mode: 'auto-resuming', canContinue: false }} />);
    const text = screen.getByTestId(NOTICE).textContent ?? '';
    expect(text).toBe(ZH);
    expect(text).not.toMatch(/额度|成本未知/);
  });

  it('② en locale renders the approved en sentence verbatim, with no quota/unknown wording', () => {
    useAppStore.setState({ language: 'en' } as never);
    render(<ResumeRow resume={{ mode: 'auto-resuming', canContinue: false }} />);
    const text = screen.getByTestId(NOTICE).textContent ?? '';
    expect(text).toBe(EN);
    expect(text).not.toMatch(/额度|quota|成本未知|unknown/i);
  });
});
