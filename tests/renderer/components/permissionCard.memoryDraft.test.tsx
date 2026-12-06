// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMemoryDraftPreview } from '../../../src/host/agent/memoryDraftPreview';
import { describeApproval } from '../../../src/renderer/components/PermissionDialog/describeApproval';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import type { PermissionRequest } from '../../../src/shared/contract/permission';

const ui = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const translations = { zh, en };

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: translations[ui.language], language: ui.language }),
}));
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({ pendingPermissionRequest: null, pendingPermissionSessionId: null }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { currentSessionId: null }) => unknown) => selector({ currentSessionId: null }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));

afterEach(cleanup);

const locales = [
  {
    language: 'zh',
    title: '保存一份记忆草稿',
    summaries: [
      '保存一份项目记忆草稿：项目用途（1/3）',
      '保存一份项目记忆草稿：重要文件（2/3）',
      '保存一份项目记忆草稿：项目约定（3/3）',
    ],
    noTopic: '保存一份项目记忆草稿',
    note: '确认前不生效：允许后新草稿会放进「设置 → 记忆」等你确认；这一项已有记忆时保留原样，不覆盖。',
    detailsLabel: '更多选项与详情',
  },
  {
    language: 'en',
    title: 'Save a memory draft',
    summaries: [
      'Save a project-memory draft: what this project is for (1/3)',
      'Save a project-memory draft: key files (2/3)',
      'Save a project-memory draft: conventions (3/3)',
    ],
    noTopic: 'Save a project-memory draft',
    note: 'Not used until you confirm it: after you allow this, a new draft waits in Settings → Memory for your confirmation. If this item already has a memory, that memory stays as it is and is not overwritten.',
    detailsLabel: 'More options & details',
  },
] as const;

function draftRequest(language: 'zh' | 'en', topic: string): PermissionRequest {
  const rawArgs = { topic, summary: 'Rain gauge reports', content: 'The project summarizes daily rainfall readings.' };
  return {
    id: 'memory-draft-request',
    tool: 'ProposeProjectMemory',
    type: 'file_write',
    timestamp: 1,
    details: {
      ...rawArgs,
      preview: { type: 'generic', ...buildMemoryDraftPreview(rawArgs, rawArgs.content, language) },
    },
  };
}

describe.each(locales)('project-memory approval ($language)', ({ language, title, summaries, noTopic, note, detailsLabel }) => {
  it('describes each topic and the review requirement using the host preview', () => {
    const t = translations[language];
    for (const [index, topic] of ['purpose', 'key-files', 'conventions'].entries()) {
      expect(describeApproval(draftRequest(language, topic), t, language)).toMatchObject({
        kind: 'memory_draft', title, question: summaries[index], consequence: note,
      });
    }
    const request = { ...draftRequest(language, 'purpose'), details: {} };
    expect(describeApproval(request, t, language).question).toBe(noTopic);
    expect(describeApproval({ ...request, tool: 'unregistered_tool' }, t, language)).toMatchObject({
      kind: 'generic',
      title: t.decisionCard.permission.genericApprovalTitle,
      question: t.decisionCard.permission.genericApprovalQuestion,
    });
  });

  it('renders the draft title, progress and review note on the folded approval card', () => {
    ui.language = language;
    render(<PermissionCard requestOverride={draftRequest(language, 'key-files')} />);
    const card = screen.getByTestId('permission-card');
    expect(within(card).getByText(title)).toBeTruthy();
    expect(within(card).getByText(summaries[1])).toBeTruthy();
    expect(within(card).getByTestId('permission-consequence').textContent).toBe(note);
    expect(card.textContent).not.toMatch(/ProposeProjectMemory|\btopic\b|\bpurpose\b|key-files/u);
    fireEvent.click(within(card).getByRole('button', { name: detailsLabel }));
    expect(within(card).getAllByText(note)).toHaveLength(1);
  });
});
