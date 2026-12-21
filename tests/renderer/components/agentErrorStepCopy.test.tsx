// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHostReason, HostReasonCode } from '../../../src/shared/contract/permission';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { resolveHostReasonCopy } from '../../../src/renderer/utils/hostReasonPresentation';
import { AgentErrorPresentation } from '../../../src/renderer/components/features/chat/AgentErrorCard';

const locale = vi.hoisted(() => ({ language: 'en' as 'en' | 'zh' }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ language: locale.language, t: locale.language === 'en' ? en : zh }),
}));

const stepReasons = [
  HostReasonCode.PermissionClassifierConfirmationRequired,
  HostReasonCode.PermissionClassifierDenied,
  HostReasonCode.PermissionPolicyConfirmationRequired,
  HostReasonCode.PermissionSkillBoundaryConfirmationRequired,
  HostReasonCode.PermissionReadOnlyConfirmationRequired,
  HostReasonCode.PermissionDeniedPeerOriginUnattended,
  HostReasonCode.PermissionPeerOriginConfirmationRequired,
  HostReasonCode.PermissionDeniedPeermsgLaunder,
  HostReasonCode.PermissionLaunderRetryConfirmationRequired,
  HostReasonCode.PermissionDeniedUserRule,
  HostReasonCode.PermissionDeniedSafetyRule,
];

describe.each(['Read', 'Write', 'Bash'])('English step summaries for %s', (toolName) => {
  it.each(stepReasons)('keeps the action separate from the predicate for %s', (code) => {
    const reason = createHostReason(code, 'internal', { toolName, senderAgentId: 'peer' });
    const summary = resolveHostReasonCopy(reason, en)?.summary;
    expect(summary).toMatch(/^This step \([^(){}]+\) (needs|did|requires|is|was|matches|hit) /);
    expect(summary).not.toContain(`(${toolName})`);
  });
});

describe('403 card', () => {
  afterEach(cleanup);

  it.each(['zh', 'en'] as const)('explains access in plain language in %s', (language) => {
    locale.language = language;
    const { container } = render(<AgentErrorPresentation
      error={{ category: 'forbidden', code: 'RUN_FAILED', httpStatus: 403, rawMessage: '403 Forbidden', timestamp: 1 }}
      messageId="message"
      sessionId="session"
    />);
    expect(container.textContent).toContain('(403)');
    expect(container.textContent).toContain(language === 'zh' ? '密钥' : 'key');
    expect(container.textContent).not.toMatch(/API Key|Forbidden/i);
  });
});
