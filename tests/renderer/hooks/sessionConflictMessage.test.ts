// @vitest-environment jsdom

import { getAgentSendFailureMessage } from '../../../src/renderer/hooks/agent/agentRuntimeFollowup';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { describe, expect, it } from 'vitest';
import { httpFailureMessage } from '../../../src/renderer/utils/httpFailureMessage';

const conflict = { status: 409, code: 'RUN_SESSION_CONFLICT' };

describe('session conflict copy', () => {
  it('mentions confirmation only for an explicit pending approval', () => {
    const input = { ...conflict, conflictReason: 'awaiting_confirmation' };
    expect(httpFailureMessage({ ...input, language: 'zh' })).toBe('这条消息没发出去：这个会话里还有一个在等你确认的旧任务。点「重试」会先结束旧任务，再把你的消息重新发送。');
    expect(httpFailureMessage({ ...input, language: 'en' })).toBe(
      'This message was not sent: an earlier task in this conversation is still waiting for your confirmation. "Retry" ends that task first, then sends your message again.',
    );
  });

  it.each(['awaiting_confirmation', 'run_unfinished', undefined])('rebuilds the bubble from HTTP fields for %s', (conflictReason) => {
    const error = Object.assign(new Error('409'), conflict, { conflictReason });
    expect(getAgentSendFailureMessage(error)).toBe(httpFailureMessage({
      ...conflict, conflictReason, language: useAppStore.getState().language,
    }));
  });

  it.each(['run_unfinished', undefined, 'unknown'])('uses neutral copy for %s', (conflictReason) => {
    const zh = httpFailureMessage({ ...conflict, conflictReason, language: 'zh' });
    const en = httpFailureMessage({ ...conflict, conflictReason, language: 'en' });
    expect(zh).toBe('这条消息没发出去：这个会话里上一个任务还没结束（可能还在收尾或恢复）。点「重试」会先结束它，再把你的消息重新发送。');
    expect(en).toBe(
      'This message was not sent: an earlier task in this conversation has not finished yet (it may still be wrapping up or recovering). "Retry" ends that task first, then sends your message again.',
    );
    expect(zh).not.toContain('等你确认');
    expect(en).not.toContain('waiting for your confirmation');
  });
});
