// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParkedApprovalInboxItem } from '../../../src/shared/contract/pendingApproval';
import { RESTART_ORIGIN_PREFIX } from '../../../src/shared/i18n/restartOriginPrefix';
import { SKILL_FOLDER_TRUST_ERROR_MARKER } from '../../../src/shared/i18n/skillFolderTrustMarker';
import { TODAY_MIDNIGHT_LABEL, TOMORROW_MIDNIGHT_LABEL } from '../../../src/shared/i18n/cronTimeAnchorLabels';
import { buildCronAgentPrompt } from '../../../src/host/cron/cronAgentPrompt';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { AutomationReviewInbox } from '../../../src/renderer/components/features/cron/AutomationReviewInbox';
import { describeSkillIpcError, isSkillFolderTrustError } from '../../../src/renderer/services/invokeSkillIPC';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const inboxState = vi.hoisted(() => ({ rows: [] as ParkedApprovalInboxItem[] }));

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    listPendingReview: async () => [],
    countPendingReview: async () => 0,
    listOutboundDrafts: async () => [],
    listParkedApprovals: async () => inboxState.rows,
  },
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { invoke: vi.fn() } }));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (select: (s: { switchSession: () => void }) => unknown) => select({ switchSession: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  inboxState.rows = [];
  useAppStore.setState({ language: 'zh' });
});

describe('host-matched shared string contracts (Acceptance ⑤)', () => {
  it('AutomationReviewInbox recognises a title marked with host RESTART_ORIGIN_PREFIX in both zh and en', async () => {
    inboxState.rows = [{
      id: 'parked-restart-1',
      sessionId: 'session-1',
      tool: 'Bash',
      displayTool: `${RESTART_ORIGIN_PREFIX}Bash`,
      status: 'pending',
      requestedAt: Date.now(),
    }];

    useAppStore.setState({ language: 'zh' });
    const { rerender } = render(<AutomationReviewInbox />);
    expect(await screen.findByText(/重启前发起 · /)).toBeTruthy();

    useAppStore.setState({ language: 'en' });
    rerender(<AutomationReviewInbox />);
    const enCard = await screen.findByText(/Started before restart · /);
    expect(enCard.textContent).not.toMatch(/[\u4e00-\u9fff]/u);
  });

  it('host SKILL_FOLDER_TRUST_ERROR_MARKER is recognised by isSkillFolderTrustError and localized in en UI', () => {
    const hostError = new Error(
      `${SKILL_FOLDER_TRUST_ERROR_MARKER}，无法为其配置技能：/tmp/demo。先在该目录打开会话并信任此项目。`,
    );
    expect(isSkillFolderTrustError(hostError)).toBe(true);

    useAppStore.setState({ language: 'zh' });
    expect(describeSkillIpcError(hostError, '操作失败')).toContain(SKILL_FOLDER_TRUST_ERROR_MARKER);

    useAppStore.setState({ language: 'en' });
    const enText = describeSkillIpcError(hostError, 'Action failed');
    expect(enText).toContain('/tmp/demo');
    expect(enText).not.toMatch(/[\u4e00-\u9fff]/u);
    expect(isSkillFolderTrustError(hostError)).toBe(true);
  });

  it('host cron prompt contains both midnight labels used verbatim by the English calendar template', () => {
    const calendarTemplate = CRON_TEMPLATES.find((tpl) => tpl.id === 'feishu-calendar-conflict')!;
    const enDraft = calendarTemplate.generate({ calendarId: 'cal_123' }, 'en');
    expect(enDraft.agentPrompt).toContain(TODAY_MIDNIGHT_LABEL);
    expect(enDraft.agentPrompt).toContain(TOMORROW_MIDNIGHT_LABEL);

    const assembled = buildCronAgentPrompt(
      enDraft.agentPrompt,
      undefined,
      true,
      new Date('2026-11-10T02:00:00Z'),
      undefined,
      undefined,
      'Asia/Shanghai',
    );
    expect(assembled).toContain(`${TODAY_MIDNIGHT_LABEL} = `);
    expect(assembled).toContain(`${TOMORROW_MIDNIGHT_LABEL} = `);
  });
});
