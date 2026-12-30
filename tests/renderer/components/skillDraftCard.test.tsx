// @vitest-environment jsdom
// ============================================================================
// SkillDraftCard 渲染测试 — 按 origin 出 badge + 分流副标题
// LLM 自沉淀草稿没有工具序列，副标题必须显示描述而非"成功 0 次"。
// ============================================================================

import React from 'react';
import { act, cleanup, fireEvent, render as renderDom, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { invoke, on, useSession } = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(() => () => {}),
  useSession: { currentSessionId: 'session-1' },
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: typeof useSession) => unknown) => selector(useSession),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { on, invoke },
}));

const hostDraftsDir = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => hostDraftsDir.dir,
  getSkillsDir: () => ({ user: { new: `${hostDraftsDir.dir}/skills`, legacy: `${hostDraftsDir.dir}/skills-legacy` } }),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/host/services/skills/distillSignalStore', () => ({
  getDistillPositiveEvidenceCount: () => 0,
  getSkillPromotionEvidenceThreshold: () => 3,
  registerDistilledSkillPromotion: () => null,
}));

import * as fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { getSkillDraftsDir, listSkillDrafts, readSkillDraftBody } from '../../../src/host/services/skills/skillDraftQueue';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { SkillDraftCard, SkillDraftNotifications } from '../../../src/renderer/components/features/chat/ChatInput/SkillDraftCard';

function render(draft: Record<string, unknown>): string {
  return renderToStaticMarkup(
    React.createElement(SkillDraftCard, {
      drafts: [draft as never],
      onResolved: () => {},
      onDismiss: () => {},
    }),
  );
}

function getElementByTestId(html: string, testId: string): { text: string; titleAttr: string | null } | null {
  const match = html.match(new RegExp(`<[^>]+data-testid="${testId}"([^>]*)>([^<]*)</[^>]+>`));
  if (!match) return null;
  const attrs = match[1] ?? '';
  const titleMatch = attrs.match(/\btitle="([^"]*)"/);
  return {
    text: match[2] ?? '',
    titleAttr: titleMatch ? titleMatch[1] : null,
  };
}

describe('SkillDraftCard', () => {
  it('LLM 自沉淀草稿：显示 AI 自沉淀 badge + 描述副标题（不显示成功次数）', () => {
    const html = render({
      id: 'd1',
      name: 'deploy-tauri-macos',
      description: '部署 Tauri 桌面应用的标准流程',
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    expect(html).toContain('Neo 从对话中整理');
    expect(html).toContain('部署 Tauri 桌面应用的标准流程');
    expect(html).not.toContain('成功 0 次');
  });

  it('经验蒸馏草稿：显示 经验蒸馏 badge + 工具序列 + 成功次数', () => {
    const html = render({
      id: 'd2',
      name: 'grep-read-edit',
      description: 'desc',
      toolSequence: ['Grep', 'Read', 'Edit'],
      occurrences: 3,
      origin: 'telemetry-distilled',
    });
    expect(html).toContain('从重复操作中整理');
    expect(html).toContain('搜索内容 → 读取文件 → 编辑文件');
    expect(html).not.toMatch(/Grep|Read|Edit/);
    expect(html).toContain('成功 3 次');
  });

  it('缺 origin（旧事件）→ 兜底按经验蒸馏渲染', () => {
    const html = render({
      id: 'd3',
      name: 'legacy',
      description: 'desc',
      toolSequence: ['Bash', 'internal_preview_v2', 'Write'],
      occurrences: 2,
    });
    expect(html).toContain('从重复操作中整理');
    expect(html).toContain('运行命令 → 操作 → 写入文件（成功 2 次）');
    expect(html).not.toMatch(/Bash|internal_preview_v2|Write/);
  });

  it('标题取描述首分句且卡片全文与属性均不出现截断 kebab 内部名', () => {
    const fullDesc = '用于制作或整理采购比价表并送财务审核的任务，覆盖统一含税价口径、标注付款账期与质保差异、给出推荐供应商理由等固定流程。';
    const html = render({
      id: 'd4',
      name: 'preparing-procurement-comparison-for-finance-rev',
      description: fullDesc,
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    const titleEl = getElementByTestId(html, 'skill-draft-title');
    const subtitleEl = getElementByTestId(html, 'skill-draft-subtitle');

    expect(titleEl).not.toBeNull();
    expect(titleEl?.text).toBe('用于制作或整理采购比价表并送财务审核的任务');
    expect(titleEl?.titleAttr).toBe(fullDesc);
    expect(subtitleEl?.text).toBe('覆盖统一含税价口径、标注付款账期与质保差异、给出推荐供应商理由等固定流程。');
    expect(html).not.toContain('preparing-procurement-comparison-for-finance-rev');
  });

  it('超长英文描述在词边界截断并加省略号，不出现残词', () => {
    const descBoundary = 'Preparing procurement comparison tables for finance review covering tax-inclusive prices and payment terms';
    const htmlBoundary = render({
      id: 'd5',
      name: 'preparing-procurement-comparison-for-finance-rev',
      description: descBoundary,
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    const titleBoundary = getElementByTestId(htmlBoundary, 'skill-draft-title');
    expect(titleBoundary?.text).toBe('Preparing procurement comparison tables…');
    expect(titleBoundary?.titleAttr).toBe(descBoundary);
    expect(htmlBoundary).not.toContain('preparing-procurement-comparison-for-finance-rev');

    const descMidWord = 'Preparing procurement comparison summaries for finance review covering payment terms';
    const htmlMidWord = render({
      id: 'd6',
      name: 'preparing-procurement-comparison-summaries-for-f',
      description: descMidWord,
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    const titleMidWord = getElementByTestId(htmlMidWord, 'skill-draft-title');
    expect(titleMidWord?.text).toBe('Preparing procurement comparison…');
    expect(titleMidWord?.text.endsWith('…')).toBe(true);
    expect(descMidWord.startsWith(titleMidWord!.text.slice(0, -1) + ' ')).toBe(true);
    expect(getElementByTestId(htmlMidWord, 'skill-draft-subtitle')?.text).toBe(
      'summaries for finance review covering payment terms',
    );
  });

  it('单句短描述省略副标题，空描述回退到未命名技能草稿且不泄露 kebab 名', () => {
    const singleHtml = render({
      id: 'd7',
      name: 'deploy-tauri-macos',
      description: '部署 Tauri 桌面应用的标准流程。',
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    expect(getElementByTestId(singleHtml, 'skill-draft-title')?.text).toBe('部署 Tauri 桌面应用的标准流程');
    expect(getElementByTestId(singleHtml, 'skill-draft-subtitle')).toBeNull();
    expect(singleHtml).not.toContain('deploy-tauri-macos');

    const emptyHtml = render({
      id: 'd8',
      name: 'legacy-unnamed-skill-draft-id',
      description: '   ',
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    expect(getElementByTestId(emptyHtml, 'skill-draft-title')?.text).toBe('未命名技能草稿');
    expect(getElementByTestId(emptyHtml, 'skill-draft-subtitle')).toBeNull();
    expect(emptyHtml).not.toContain('legacy-unnamed-skill-draft-id');
  });

  it('无标点超长中文描述按字截断并附省略号', () => {
    const longCjk = '用于制作或整理采购比价表并送财务审核并统一含税价口径以及标注付款账期与质保差异并给出推荐供应商理由';
    const html = render({
      id: 'd9',
      name: 'long-cjk-procurement-comparison',
      description: longCjk,
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    const titleEl = getElementByTestId(html, 'skill-draft-title');
    expect(titleEl?.text.endsWith('…')).toBe(true);
    expect(titleEl?.text.length).toBeLessThanOrEqual(40);
    expect(titleEl?.titleAttr).toBe(longCjk);
    expect(html).not.toContain('long-cjk-procurement-comparison');
  });
});

const previewDraft = {
  id: 'quotes-draft',
  name: 'compare-quotes',
  description: '采购比价流程：核对报价与付款条件',
  toolSequence: [],
  occurrences: 0,
  origin: 'user-described' as const,
  sessionId: 'session-1',
};

afterEach(() => {
  cleanup();
  invoke.mockReset();
  useSession.currentSessionId = 'session-1';
});

it('loads the body on Preview and hides it without resolving the draft', async () => {
  invoke.mockResolvedValue('[IF 比较多家供应商报价]\n\n1. **核对报价与币种**');
  const onResolved = vi.fn();
  renderDom(<SkillDraftCard drafts={[previewDraft]} onResolved={onResolved} onDismiss={() => {}} />);
  expect(screen.getByText('根据你的描述起草')).toBeTruthy();
  expect(screen.getByTestId('skill-draft-title').textContent).toBe('采购比价流程');
  expect(invoke).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '预览' }));
  expect(await screen.findByText('核对报价与币种')).toBeTruthy();
  expect(screen.getByText('比较多家供应商报价')).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith('skill:draft:read', previewDraft.id);

  fireEvent.click(screen.getByRole('button', { name: '收起预览' }));
  expect(screen.queryByTestId('skill-draft-preview')).toBeNull();
  expect(onResolved).not.toHaveBeenCalled();
});

it('shows a pending name conflict on a live draft after checking the queue', async () => {
  const draft = { ...previewDraft, origin: 'telemetry-distilled' as const };
  invoke.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...draft, nameConflict: true }]);

  renderDom(<SkillDraftNotifications />);
  const [[, receive]] = on.mock.calls.slice(-1) as unknown as [[string, (event: unknown) => void]];
  await act(async () => receive({
    type: 'skill_draft_pending',
    data: { sessionId: draft.sessionId, drafts: [draft] },
  }));

  expect((await screen.findByRole('alert')).textContent).toContain('已有同名技能');
  expect(screen.getByRole('button', { name: '采纳' })).toBeTruthy();
});

it('requires an explicit backup action for a pre-upgrade install', async () => {
  invoke.mockResolvedValue({ success: true, backupPath: 'backup/original.md' });
  const onResolved = vi.fn();
  const draft = { ...previewDraft, origin: 'telemetry-distilled' as const, nameConflict: true, backupRevision: 'revision' };
  renderDom(<SkillDraftCard drafts={[draft]} onResolved={onResolved} onDismiss={() => {}} />);
  expect(screen.getByRole('alert').textContent).toContain('原件会备份');
  expect(screen.queryByRole('button', { name: '采纳' })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '备份并更新' })));
  expect(invoke).toHaveBeenCalledExactlyOnceWith('skill:draft:confirm', draft.id, undefined, { backupAndReplace: 'revision' });
  expect(onResolved).toHaveBeenCalledWith(draft.id);
});

it('shows a confirmation conflict inline and keeps the draft on the card', async () => {
  invoke.mockResolvedValue({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
  const onResolved = vi.fn();
  const draft = { ...previewDraft, origin: 'telemetry-distilled' as const };
  renderDom(<SkillDraftCard drafts={[draft]} onResolved={onResolved} onDismiss={() => {}} />);

  fireEvent.click(screen.getByRole('button', { name: '采纳' }));

  expect((await screen.findByRole('alert')).textContent).toContain('已有同名技能');
  expect(onResolved).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '采纳' })).toBeTruthy();
});

it('hydrates only the current session and ignores a late response for the previous session', async () => {
  const otherDraft = {
    ...previewDraft, id: 'other', sessionId: 'session-2', description: '核对发票流程',
  };
  let resolveFirst!: (drafts: Array<typeof previewDraft>) => void;
  invoke.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
  invoke.mockResolvedValue([previewDraft, otherDraft]);

  const { rerender } = renderDom(<SkillDraftNotifications />);
  useSession.currentSessionId = 'session-2';
  rerender(<SkillDraftNotifications />);

  expect(await screen.findByText('核对发票流程')).toBeTruthy();
  await act(async () => { resolveFirst([previewDraft, otherDraft]); });
  expect(screen.queryByText('采购比价流程')).toBeNull();

  useSession.currentSessionId = 'session-1';
  rerender(<SkillDraftNotifications />);
  await waitFor(() => expect(screen.getByText('采购比价流程')).toBeTruthy());
  expect(screen.queryByText('核对发票流程')).toBeNull();
  expect(invoke.mock.calls).toEqual(Array.from({ length: 3 }, () => ['skill:draft:list']));
});

describe('displayName title', () => {
  const slug = 'summarizing-weekly-competitor-briefs';
  const kebab = /\b[a-z]+(?:-[a-z0-9]+){2,}\b/;

  it('uses displayName for the title and the expanded preview shows the human H1, never the slug', async () => {
    invoke.mockResolvedValue('# 整理每周竞品动态速报\n\n> 整理每周竞品动态速报，固定按三步走\n\n[IF 用户要整理每周竞品动态速报]\n\n1. 挑出本周新上线动作');
    renderDom(
      <SkillDraftCard
        drafts={[{
          id: `${slug}-1`,
          name: slug,
          displayName: '整理每周竞品动态速报',
          description: '整理每周竞品动态速报，固定按三步走',
          toolSequence: [],
          occurrences: 0,
          origin: 'llm-review',
        }]}
        onResolved={() => {}}
        onDismiss={() => {}}
      />,
    );
    const title = screen.getByTestId('skill-draft-title');
    expect(title.textContent).toBe('整理每周竞品动态速报');
    fireEvent.click(screen.getByRole('button', { name: '预览' }));
    expect(await screen.findByRole('heading', { name: '整理每周竞品动态速报' })).toBeTruthy();
    const preview = screen.getByTestId('skill-draft-preview');
    const card = screen.getByTestId('skill-draft-card');
    expect(preview.textContent).not.toContain(slug);
    expect(card.textContent).not.toMatch(kebab);
    expect(card.innerHTML).not.toContain(slug);
  });

  it('English displayName stays English', () => {
    const html = render({
      id: `${slug}-2`,
      name: slug,
      displayName: 'Summarize weekly competitor briefs',
      description: 'Summarize weekly competitor briefs. Pick new launches first.',
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    expect(getElementByTestId(html, 'skill-draft-title')?.text).toBe('Summarize weekly competitor briefs');
    expect(html).not.toContain(slug);
  });

  it('legacy draft without displayName falls back to the description clause, not the slug', () => {
    const html = render({
      id: `${slug}-3`,
      name: slug,
      description: '整理每周竞品动态速报，固定按三步走',
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
    });
    expect(getElementByTestId(html, 'skill-draft-title')?.text).toBe('整理每周竞品动态速报');
    expect(html).not.toContain(slug);
  });

  it('legacy draft hydrated from the list (displayName resolved to the slug) still shows the description clause', async () => {
    invoke.mockResolvedValue([{
      id: `${slug}-4`,
      name: slug,
      displayName: slug,
      description: '整理每周竞品动态速报，固定按三步走',
      toolSequence: [],
      occurrences: 0,
      origin: 'llm-review',
      sessionId: 'session-1',
    }]);
    renderDom(<SkillDraftNotifications />);
    const title = await screen.findByTestId('skill-draft-title');
    expect(title.textContent).toBe('整理每周竞品动态速报');
    expect(screen.getByTestId('skill-draft-card').innerHTML).not.toContain(slug);
  });
});

describe('legacy pending draft from before displayName (real queue, literal old files)', () => {
  const slug = 'summarizing-weekly-competitor-briefs';
  const description = '整理每周竞品动态速报，固定按三步：挑出本周新上线动作、对比我方差异、给一线销售两句应对说辞';
  const legacySkillMd = [
    '---',
    `name: ${slug}`,
    `description: "${description}"`,
    'depends: []',
    `provides: [skill:${slug}]`,
    'user-invocable: true',
    'context: inline',
    'metadata:',
    '  source: llm-review',
    '  distilled-at: "2026-12-01"',
    '  session: "session-1"',
    '---',
    '',
    `# ${slug}`,
    '',
    `> ${description}`,
    '',
    '[IF 用户要整理每周竞品动态速报]',
    '',
    '1. 挑出本周新上线动作',
    '',
  ].join('\n');

  afterEach(async () => {
    if (hostDraftsDir.dir) await fs.rm(hostDraftsDir.dir, { recursive: true, force: true });
    hostDraftsDir.dir = '';
  });

  it('list hydration + expanded preview show the Chinese title and never the slug', async () => {
    hostDraftsDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sdc-legacy-'));
    const id = `${slug}-1717300000000`;
    const draftDir = path.join(getSkillDraftsDir(), id);
    await fs.mkdir(draftDir, { recursive: true });
    await fs.writeFile(path.join(draftDir, 'draft.json'), JSON.stringify({
      id, name: slug, description, patternKey: 'llm-review:legacy', toolSequence: [], occurrences: 0,
      origin: 'llm-review', sessionId: 'session-1', createdAt: 1717300000000, status: 'pending',
    }), 'utf-8');
    await fs.writeFile(path.join(draftDir, 'SKILL.md'), legacySkillMd, 'utf-8');
    invoke.mockImplementation((channel: string, draftId?: string) => (
      channel === 'skill:draft:list' ? listSkillDrafts() : readSkillDraftBody(draftId!)
    ));

    renderDom(<SkillDraftNotifications />);
    expect((await screen.findByTestId('skill-draft-title')).textContent).toBe('整理每周竞品动态速报');
    fireEvent.click(screen.getByRole('button', { name: '预览' }));
    expect(await screen.findByRole('heading', { name: '整理每周竞品动态速报' })).toBeTruthy();
    const card = screen.getByTestId('skill-draft-card');
    expect(screen.getByTestId('skill-draft-preview').textContent).toContain('挑出本周新上线动作');
    expect(card.innerHTML).not.toContain(slug);
    expect(card.textContent).not.toMatch(/\b[a-z]+(?:-[a-z0-9]+){2,}\b/);
    expect(invoke.mock.calls).toEqual([['skill:draft:list'], ['skill:draft:read', id]]);
  });
});

it('keeps the trial invitation on web drafts only', () => {
  const demo = { id: 'one', origin: 'demonstration', description: 'Report', toolSequence: [], occurrences: 0 };
  const desktop = render({ ...demo, name: 'desktop-steps-1234' });
  expect(desktop).toContain('查看和编辑示范步骤');
  expect(desktop).not.toContain('试跑');
  expect(render({ ...demo, name: 'browser-steps-1234' })).toContain('查看示范步骤和试跑结果');
});

it.each([
  ['zh', '采纳', '有操作没录下来，不能试跑或启用。请丢弃后重新示范一次。', '请先换一份工作簿试跑'],
  ['en', 'Accept', 'Some actions were not recorded, so these steps cannot be tried or enabled. Discard them and show the steps again.', 'Try the steps on another workbook'],
] as const)('explains recording gaps when adopting a gapped desktop draft (%s)', async (language, acceptLabel, expected, notExpected) => {
  const prevLang = useAppStore.getState().language;
  useAppStore.setState({ language });
  useToastStore.setState({ toasts: [] });
  invoke.mockResolvedValue({ success: false, error: 'DEMO_RECORDING_GAPS' });
  try {
    renderDom(
      <SkillDraftCard
        drafts={[{
          id: 'desktop-gap-1',
          name: 'desktop-steps-gap1',
          description: '在 Excel 里示范的步骤 · 季度销售.xlsx',
          toolSequence: [],
          occurrences: 0,
          origin: 'demonstration',
        }]}
        onResolved={() => {}}
        onDismiss={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: acceptLabel }));
    await waitFor(() => {
      const messages = useToastStore.getState().toasts.map(t => t.message);
      expect(messages).toContain(expected);
      expect(messages.join(' ')).not.toContain(notExpected);
    });
  } finally {
    cleanup();
    useToastStore.setState({ toasts: [] });
    useAppStore.setState({ language: prevLang });
  }
});
