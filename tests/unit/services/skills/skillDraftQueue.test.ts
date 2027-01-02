// ============================================================================
// SkillDraftQueue Tests (GAP-005)
// 测试 skill 草稿队列：入队去重、列表、确认入库、拒绝 ledger
// ============================================================================

import { recordDistilledSkillFeedback } from '../../../../src/host/services/skills/skillEvidenceLifecycle';
import { demoRoutes } from '../../../../src/host/ipc/workspaceDemo.ipc';
import { synthesizeDemo } from '../../../../src/host/services/surfaceExecution/demoDraft';
import { demoReadiness } from '../../../../src/shared/contract/demoDraft';
import type { DemoStep, DemoAction, DemoState } from '../../../../src/shared/contract/demoObservation';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

vi.mock('fs/promises', async (importOriginal) => {
  const disk = await importOriginal<typeof import('fs/promises')>();
  return { ...disk, rename: vi.fn(disk.rename), link: vi.fn(disk.link) };
});

const mockConfigDir = vi.hoisted(() => {
  return { dir: '' };
});

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
  getSkillsDir: () => ({
    user: {
      new: path.join(mockConfigDir.dir, 'skills'),
      legacy: path.join(mockConfigDir.dir, 'skills-legacy'),
    },
  }),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const evidenceMocks = vi.hoisted(() => ({
  recordDistilledSkillVote: vi.fn(),
  getDistillPositiveEvidenceCount: vi.fn((): number | null => 3),
  getSkillPromotionEvidenceThreshold: vi.fn(() => 3),
  registerDistilledSkillPromotion: vi.fn((input: { skillName: string; patternKey: string; promotedAt: number }) => ({
    ...input,
    status: 'active',
    initialPositiveEvidence: 3,
    importanceCount: 3,
    updatedAt: input.promotedAt,
  })),
}));

vi.mock('../../../../src/host/services/skills/distillSignalStore', () => evidenceMocks);

const disableSkill = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/skills/skillRepositoryService', () => ({
  getSkillRepositoryService: () => ({ initialize: async () => {}, disableSkill }),
}));
vi.mock('../../../../src/host/services/skills/skillDiscoveryService', () => ({
  getSkillDiscoveryService: () => ({ registerSkillsToToolSearch: async () => {} }),
}));


import {
  enqueueSkillDraft,
  listSkillDrafts,
  readSkillDraftBody,
  confirmSkillDraft,
  rejectSkillDraft,
  getSkillDraftsDir,
  generateDraftSkillMd,
} from '../../../../src/host/services/skills/skillDraftQueue';
import { LEARNING_PIPELINE, SKILL_REVIEW } from '../../../../src/shared/constants';

function makeDraftInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'source-change-workflow',
    description: '自动蒸馏的源码变更工作流：定位 → 阅读 → 修改（成功 3 次）',
    patternKey: 'Grep → Read → Edit',
    toolSequence: ['Grep', 'Read', 'Edit'],
    occurrences: 3,
    sessionId: 'session-1',
    exampleSteps: [
      { toolName: 'Grep', args: { pattern: 'foo' } },
      { toolName: 'Read', args: { file_path: '/tmp/a.ts' } },
      { toolName: 'Edit', args: { file_path: '/tmp/a.ts' } },
    ],
    timestamp: 1717300000000,
    ...overrides,
  };
}

describe('skillDraftQueue', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sdq-test-'));
    mockConfigDir.dir = tmpDir;
    evidenceMocks.getDistillPositiveEvidenceCount.mockReset();
    evidenceMocks.getDistillPositiveEvidenceCount.mockReturnValue(3);
    evidenceMocks.getSkillPromotionEvidenceThreshold.mockReset();
    evidenceMocks.getSkillPromotionEvidenceThreshold.mockReturnValue(3);
    evidenceMocks.registerDistilledSkillPromotion.mockClear();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // --------------------------------------------------------------------------
  // 草稿生成
  // --------------------------------------------------------------------------

  it('synthesizes only stopped events, discards dates and persists edits without granting adoption', async () => {
    const field = (name: string, value: string): DemoStep => ({ kind: 'field', name, value, role: 'date', region: 'main' });
    const steps: DemoStep[] = [
      field('Start', '2026-12-08'), { kind: 'click', role: 'date', name: 'End', region: 'main' },
      field('End', '2026-12-14'), { kind: 'field', role: 'select', region: 'main', name: 'Status', value: 'Paid' },
      { kind: 'download', name: 'first.csv' }, { kind: 'download', name: 'report.csv' },
    ];
    let state: DemoState = { state: 'stopped', siteOrigin: 'https://example.org', reason: 'done', recordingId: 'example1', steps, remainingMs: 0 };
    const ctx = { getUserBrowserLinks: () => ({ demo: (_id: string, action: DemoAction): DemoState => {
      if (action === 'discard') state = { state: 'idle', steps: [], remainingMs: 0 };
      return state;
    } }) };
    const input = { conversationId: 'session-1', recordingId: 'example1', language: 'en' };
    const { draft } = await demoRoutes.demoSynthesize(ctx, input);
    expect(JSON.stringify(draft)).not.toContain('2026-12-08');
    expect(JSON.stringify(draft)).not.toContain('2026-12-14');
    expect(draft.steps[0]).toMatchObject({ events: [1, 2, 3], value: { type: 'period', source: null } });
    expect(draft.success).toContain('report.csv');
    expect(demoReadiness(draft).missing).toHaveLength(2);
    draft.steps[0].value!.source = 'lastWeek';
    draft.steps[1].value!.source = 'fixed';
    draft.steps[1].cells.before.text = 'Check the shop';
    expect(demoReadiness(draft).trialReady).toBe(true);
    const saved = await demoRoutes.demoSave(ctx, { ...input, draft });
    const draftId = saved.draftId!;
    await expect(demoRoutes.demoSynthesize(ctx, input)).rejects.toThrow('DEMO_STOPPED_REQUIRED');
    expect(await fs.readFile(path.join(getSkillDraftsDir(), draftId, 'SKILL.md'), 'utf8')).toContain('Check the shop');
    expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
    expect(evidenceMocks.getDistillPositiveEvidenceCount).not.toHaveBeenCalled();
    draft.steps[0].value!.source = null;
    draft.steps.pop();
    const updated = await demoRoutes.demoUpdate(ctx, { ...input, draftId, draft });
    expect(updated.draft).not.toHaveProperty('readiness');
    expect(updated.readiness).toEqual({ trialReady: false, missing: [{ source: 'Date range' }, { success: true }] });
    await expect(demoRoutes.demoUpdate(ctx, { ...input, draftId, draft })).rejects.toThrow('DEMO_STALE');
    await expect(demoRoutes.demoRead(ctx, { conversationId: 'other', draftId })).rejects.toThrow('DEMO_UNAVAILABLE');
    const disk = JSON.parse(await fs.readFile(path.join(getSkillDraftsDir(), draftId, 'steps.json'), 'utf8'));
    expect(disk.readiness).toEqual(updated.readiness);
    expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
  });

  it('keeps page boundaries and saves incomplete demonstrations through the queue', async () => {
    const draft = synthesizeDemo([
      { kind: 'field', name: '开始', role: 'text', region: '', value: '2026-12-08' },
      { kind: 'navigation', path: '/report', title: '报表' },
      { kind: 'field', name: '结束', role: 'date', region: '', value: '2026-12-14' },
    ], 'zh');
    expect(draft.steps[0].value).toEqual({ type: 'date', required: true, source: null, label: '开始' });
    expect(JSON.stringify(draft)).not.toContain('2026-12');
    expect(demoReadiness(draft).missing).toHaveLength(3);
    const meta = await enqueueSkillDraft({ name: 'browser-report-example', origin: 'demonstration',
      description: '网页操作', sessionId: 'session-1', patternKey: 'example', demonstration: draft });
    expect(meta?.origin).toBe('demonstration');
    expect(await confirmSkillDraft(meta!.id)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
  });

  const describedBody = '[IF Comparing supplier quotes]\n\n1. Check prices and currencies.';
  const describedInput = () => makeDraftInput({
    name: 'compare-supplier-quotes',
    description: 'Compare "supplier quotes" for allocation',
    origin: 'user-described',
    patternKey: 'user-described:compare-supplier-quotes',
    toolSequence: [],
    occurrences: 0,
    body: describedBody,
  });

  it('confirms a user-described draft with zero evidence and no distillation registration', async () => {
    evidenceMocks.getDistillPositiveEvidenceCount.mockReturnValue(0);
    const draft = (await enqueueSkillDraft(describedInput()))!;
    await expect(fs.access(path.join(tmpDir, 'skills'))).rejects.toMatchObject({ code: 'ENOENT' });

    const result = await confirmSkillDraft(draft.id);
    expect(result.success).toBe(true);
    expect(await fs.readFile(result.skillPath!, 'utf8')).toContain(describedBody);
    expect(await listSkillDrafts()).toEqual([]);
    expect(await enqueueSkillDraft(describedInput())).toBeNull();
    expect(evidenceMocks.getDistillPositiveEvidenceCount).not.toHaveBeenCalled();
    expect(evidenceMocks.registerDistilledSkillPromotion).not.toHaveBeenCalled();
  });

  it.each(['telemetry-distilled', 'llm-review'])('keeps the usage evidence gate for %s', async (origin) => {
    evidenceMocks.getDistillPositiveEvidenceCount.mockReturnValue(0);
    const draft = (await enqueueSkillDraft(makeDraftInput({ origin, body: describedBody })))!;
    expect(await confirmSkillDraft(draft.id)).toMatchObject({ success: false, error: expect.stringContaining('正向证据不足') });
    expect(await listSkillDrafts()).toHaveLength(1);
  });

  it('reads the draft Markdown without frontmatter and rejects invalid IDs', async () => {
    const draft = (await enqueueSkillDraft(describedInput()))!;
    await expect(readSkillDraftBody(draft.id)).resolves.toBe(describedBody);
    await expect(readSkillDraftBody(`../${draft.id}`)).resolves.toBeNull();
    await expect(readSkillDraftBody('..')).resolves.toBeNull();
    await expect(readSkillDraftBody('missing')).resolves.toBeNull();
  });

  it('preserves an existing saved skill with the same name', async () => {
    const draft = (await enqueueSkillDraft(describedInput()))!;
    const existingDir = path.join(tmpDir, 'skills', draft.name);
    await fs.mkdir(existingDir, { recursive: true });
    await fs.writeFile(path.join(existingDir, 'SKILL.md'), 'original');
    expect(await confirmSkillDraft(draft.id)).toMatchObject({ success: false });
    expect(await fs.readFile(path.join(existingDir, 'SKILL.md'), 'utf8')).toBe('original');
    expect(await listSkillDrafts()).toHaveLength(1);
  });

  describe('displayName (human title separate from the slug id)', () => {
    const slug = 'summarizing-weekly-competitor-briefs';
    const zhDescription = '整理每周竞品动态速报，固定按三步：挑出本周新上线动作、对比我方差异、给一线销售两句应对说辞';
    const reviewBody = '[IF 用户要整理每周竞品动态速报]\n\n1. 挑出本周新上线动作\n2. 对比我方现有方案差异';
    const reviewInput = (overrides: Record<string, unknown> = {}) => makeDraftInput({
      name: slug,
      description: zhDescription,
      origin: 'llm-review',
      patternKey: 'llm-review:weekly-brief',
      toolSequence: [],
      occurrences: 0,
      exampleSteps: [],
      body: reviewBody,
      ...overrides,
    });

    it('stores displayName next to the slug in draft.json and uses it as the SKILL.md H1', async () => {
      const draft = (await enqueueSkillDraft(reviewInput()))!;
      expect(draft.displayName).toBe('整理每周竞品动态速报');

      const draftDir = path.join(getSkillDraftsDir(), draft.id);
      const stored = JSON.parse(await fs.readFile(path.join(draftDir, 'draft.json'), 'utf-8'));
      expect(stored).toMatchObject({ name: slug, displayName: '整理每周竞品动态速报', description: zhDescription });
      expect(draft.id.startsWith(`${slug}-`)).toBe(true);

      const skillMd = await fs.readFile(path.join(draftDir, 'SKILL.md'), 'utf-8');
      expect(skillMd).toContain(`name: ${slug}\n`);
      expect(skillMd).toContain(`provides: [skill:${slug}]`);
      expect(skillMd).toContain('\n# 整理每周竞品动态速报\n');
      expect(skillMd).not.toContain(`# ${slug}`);

      const preview = (await readSkillDraftBody(draft.id))!;
      expect(preview.startsWith('# 整理每周竞品动态速报')).toBe(true);
      expect(preview).not.toContain(slug);
      expect((await listSkillDrafts())[0]).toMatchObject({ name: slug, displayName: '整理每周竞品动态速报' });
    });

    it('telemetry drafts also get the human H1 instead of the slug', async () => {
      const draft = (await enqueueSkillDraft(makeDraftInput()))!;
      expect(draft.displayName).toBe('自动蒸馏的源码变更工作流');
      const preview = (await readSkillDraftBody(draft.id))!;
      expect(preview.startsWith('# 自动蒸馏的源码变更工作流')).toBe(true);
      expect(preview).not.toContain('source-change-workflow');
    });

    it('English descriptions keep an English title', async () => {
      const draft = (await enqueueSkillDraft(reviewInput({
        description: 'Summarize weekly competitor briefs. Pick new launches first.',
      })))!;
      expect(draft.displayName).toBe('Summarize weekly competitor briefs');
      const preview = (await readSkillDraftBody(draft.id))!;
      expect(preview.startsWith('# Summarize weekly competitor briefs')).toBe(true);
      expect(preview).not.toContain(slug);
    });

    // 升级前的原样文件：draft.json 没有 displayName，SKILL.md 的 H1 是 slug（旧 generateDraftSkillMd 产物）
    const legacyReviewSkillMd = [
      '---',
      `name: ${slug}`,
      `description: "${zhDescription}"`,
      'depends: []',
      `provides: [skill:${slug}]`,
      'user-invocable: true',
      'context: inline',
      'metadata:',
      '  source: llm-review',
      '  distilled-at: "2026-12-01"',
      '  session: "session-legacy"',
      '---',
      '',
      `# ${slug}`,
      '',
      `> ${zhDescription}`,
      '',
      '[IF 用户要整理每周竞品动态速报]',
      '',
      '1. 挑出本周新上线动作',
      '2. 对比我方现有方案差异',
      '',
      '',
    ].join('\n');
    const legacyTelemetrySkillMd = [
      '---',
      'name: source-change-workflow',
      'description: "自动蒸馏的源码变更工作流：定位 → 阅读 → 修改（成功 3 次）"',
      'depends: []',
      'provides: [skill:source-change-workflow]',
      'user-invocable: true',
      'allowed-tools: "Grep,Read,Edit"',
      'requires_tools: [Grep, Read, Edit]',
      'context: inline',
      'metadata:',
      '  source: telemetry-distilled',
      '  distilled-at: "2026-12-01"',
      '  session: "session-legacy"',
      '  occurrences: "3"',
      '---',
      '',
      '# source-change-workflow',
      '',
      '> 自动蒸馏的源码变更工作流：定位 → 阅读 → 修改（成功 3 次）',
      '',
      '本工作流在历史会话中成功重复了 3 次，由经验沉淀管线自动蒸馏。',
      '',
      '## 工作流步骤',
      '',
      '1. `Grep`',
      '',
    ].join('\n');

    async function writeLegacyDraft(id: string, meta: Record<string, unknown>, skillMd: string): Promise<string> {
      const draftDir = path.join(getSkillDraftsDir(), id);
      await fs.mkdir(draftDir, { recursive: true });
      await fs.writeFile(path.join(draftDir, 'draft.json'), JSON.stringify({
        id,
        toolSequence: [],
        occurrences: 0,
        sessionId: 'session-legacy',
        createdAt: 1717300000000,
        status: 'pending',
        ...meta,
      }), 'utf-8');
      await fs.writeFile(path.join(draftDir, 'SKILL.md'), skillMd, 'utf-8');
      return draftDir;
    }

    it.each(['review', 'telemetry', 'empty', 'user-described', 'custom'])('installs legacy title: %s', async variant => {
      const telemetry = variant === 'telemetry';
      const name = telemetry ? 'source-change-workflow' : slug;
      const origin = telemetry ? 'telemetry-distilled' : variant === 'user-described' ? variant : 'llm-review';
      const md = telemetry ? legacyTelemetrySkillMd : variant === 'custom'
        ? legacyReviewSkillMd.replace(`# ${slug}`, '# My own heading') : legacyReviewSkillMd;
      const description = variant === 'empty' ? '' : telemetry ? '自动蒸馏的源码变更工作流' : zhDescription;
      await writeLegacyDraft('old', { name, description, origin, patternKey: variant }, md);
      const preview = (await readSkillDraftBody('old'))!;
      const result = await confirmSkillDraft('old');
      expect(result.success).toBe(true);
      const installed = await fs.readFile(path.join(mockConfigDir.dir, 'skills', name, 'SKILL.md'), 'utf8');
      const [header, body] = installed.split('\n---\n');
      expect(header).toBe(md.split('\n---\n')[0]);
      expect(body.trim()).toBe(preview);
      if (variant === 'empty') expect(body).not.toContain(`# ${slug}`);
      if (variant === 'custom' || variant === 'user-described') expect(installed).toBe(md);
      const ledger = JSON.parse(await fs.readFile(path.join(getSkillDraftsDir(), 'accepted.json'), 'utf8'));
      expect(ledger[0].installedSha256).toBe(createHash('sha256').update(installed).digest('hex'));
    });

    it('reads a legacy draft (no displayName, slug H1) without throwing and never previews the slug', async () => {
      const id = `${slug}-1717300000000`;
      const draftDir = await writeLegacyDraft(id, {
        name: slug, description: zhDescription, patternKey: 'llm-review:legacy', origin: 'llm-review',
      }, legacyReviewSkillMd);

      const drafts = await listSkillDrafts();
      expect(drafts).toHaveLength(1);
      expect(drafts[0].name).toBe(slug);
      expect(drafts[0].displayName).toBe(slug);
      expect(JSON.parse(await fs.readFile(path.join(draftDir, 'draft.json'), 'utf-8'))).not.toHaveProperty('displayName');

      const preview = (await readSkillDraftBody(id))!;
      expect(preview.split('\n')[0]).toBe('# 整理每周竞品动态速报');
      expect(preview).not.toContain(slug);
      expect(preview).toContain('[IF 用户要整理每周竞品动态速报]\n\n1. 挑出本周新上线动作');
      expect(await fs.readFile(path.join(draftDir, 'SKILL.md'), 'utf-8')).toBe(legacyReviewSkillMd);

      expect(await enqueueSkillDraft(reviewInput({ patternKey: 'llm-review:legacy' }))).toBeNull();
      expect(await rejectSkillDraft(id)).toEqual({ success: true });
    });

    it('legacy telemetry draft previews the description title instead of the slug H1', async () => {
      const id = 'source-change-workflow-1717300000000';
      await writeLegacyDraft(id, {
        name: 'source-change-workflow',
        description: '自动蒸馏的源码变更工作流：定位 → 阅读 → 修改（成功 3 次）',
        patternKey: 'Grep → Read → Edit',
        origin: 'telemetry-distilled',
        toolSequence: ['Grep', 'Read', 'Edit'],
        occurrences: 3,
      }, legacyTelemetrySkillMd);
      const preview = (await readSkillDraftBody(id))!;
      expect(preview.split('\n')[0]).toBe('# 自动蒸馏的源码变更工作流');
      expect(preview).not.toContain('source-change-workflow');
    });

    it('legacy draft with an empty description drops the slug H1 instead of showing it', async () => {
      const id = `${slug}-1717300000001`;
      await writeLegacyDraft(id, {
        name: slug, description: '', patternKey: 'llm-review:legacy-empty', origin: 'llm-review',
      }, legacyReviewSkillMd);
      const preview = (await readSkillDraftBody(id))!;
      expect(preview).not.toContain(`# ${slug}`);
      expect(preview.startsWith('> ')).toBe(true);
    });

    it('omits the H1 when there is no display name and keeps the slug frontmatter', () => {
      const md = generateDraftSkillMd({
        name: slug,
        description: zhDescription,
        origin: 'llm-review',
        sessionId: 's',
        createdAt: 1717300000000,
        body: reviewBody,
      });
      expect(md).toContain(`name: ${slug}\n`);
      expect(md).toContain(`provides: [skill:${slug}]`);
      expect(md).not.toMatch(/^# /m);
    });
  });

  describe('generateDraftSkillMd', () => {
    it('should generate SKILL.md with frontmatter and steps', () => {
      const input = makeDraftInput();
      const md = generateDraftSkillMd({
        name: input.name,
        description: input.description,
        toolSequence: input.toolSequence,
        occurrences: input.occurrences,
        sessionId: input.sessionId,
        exampleSteps: input.exampleSteps,
        createdAt: input.timestamp,
      });

      expect(md).toContain('name: source-change-workflow');
      expect(md).toContain('source: telemetry-distilled');
      expect(md).toContain('allowed-tools: "Grep,Read,Edit"');
      expect(md).toContain('requires_tools: [Grep, Read, Edit]');
      expect(md).toContain('1. `Grep`');
      expect(md).toContain('3. `Edit`');
    });
  });

  // --------------------------------------------------------------------------
  // 入队 + 列表
  // --------------------------------------------------------------------------

  describe('enqueueSkillDraft / listSkillDrafts', () => {
    it('should enqueue a draft and list it as pending', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput());
      expect(meta).not.toBeNull();
      expect(meta!.status).toBe('pending');

      const drafts = await listSkillDrafts();
      expect(drafts).toHaveLength(1);
      expect(drafts[0].name).toBe('source-change-workflow');

      // SKILL.md 写在草稿目录里，不在 skills 目录（严禁自动入库）
      const draftSkillMd = path.join(getSkillDraftsDir(), meta!.id, 'SKILL.md');
      await expect(fs.access(draftSkillMd)).resolves.toBeUndefined();
      await expect(fs.access(path.join(tmpDir, 'skills'))).rejects.toThrow();
    });

    it('should put drafts dir outside the skills discovery path', () => {
      const draftsDir = getSkillDraftsDir();
      expect(draftsDir).toBe(path.join(tmpDir, LEARNING_PIPELINE.DRAFTS_DIR_NAME));
      expect(draftsDir.startsWith(path.join(tmpDir, 'skills'))).toBe(false);
    });

    it('should reject low-value tool-sequence names before writing a draft', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput({ name: 'grep-read-edit' }));

      expect(meta).toBeNull();
      expect(await listSkillDrafts()).toEqual([]);
    });

    it('should skip enqueue for duplicate patternKey already pending', async () => {
      const first = await enqueueSkillDraft(makeDraftInput());
      const second = await enqueueSkillDraft(makeDraftInput({ timestamp: 1717300001000 }));
      expect(first).not.toBeNull();
      expect(second).toBeNull();

      const drafts = await listSkillDrafts();
      expect(drafts).toHaveLength(1);
    });

    it('should return empty list when queue dir does not exist', async () => {
      expect(await listSkillDrafts()).toEqual([]);
    });
  });

  // --------------------------------------------------------------------------
  // 确认入库
  // --------------------------------------------------------------------------

  describe('confirmSkillDraft', () => {
    it('keeps the draft pending when positive usage evidence is below N', async () => {
      evidenceMocks.getDistillPositiveEvidenceCount.mockReturnValue(2);
      const meta = await enqueueSkillDraft(makeDraftInput());

      const result = await confirmSkillDraft(meta!.id);

      expect(result.success).toBe(false);
      expect(result.error).toContain('当前 2 次');
      expect(result.error).toContain('至少需要 3 次');
      expect(await listSkillDrafts()).toHaveLength(1);
      expect(evidenceMocks.registerDistilledSkillPromotion).not.toHaveBeenCalled();
      await expect(fs.access(path.join(tmpDir, 'skills'))).rejects.toThrow();
    });

    it('preserves a handwritten skill and leaves a colliding distilled draft pending', async () => {
      const meta = (await enqueueSkillDraft(makeDraftInput()))!;
      const target = path.join(tmpDir, 'skills', meta.name, 'SKILL.md');
      const original = `---\nname: ${meta.name}\ndescription: Handwritten workflow\n---\n\nMy own instructions.\n`;
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, original);

      const result = await confirmSkillDraft(meta.id);

      expect(await fs.readFile(target, 'utf-8')).toBe(original);
      expect(result).toEqual({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
      expect(await listSkillDrafts()).toContainEqual(expect.objectContaining({ id: meta.id, nameConflict: true }));
      expect(evidenceMocks.registerDistilledSkillPromotion).not.toHaveBeenCalled();
    });

    it.each(['before listing', 'during confirmation'])('protects a handwritten body with the original distilled header edited %s', async (when) => {
      const initial = (await enqueueSkillDraft(makeDraftInput()))!;
      const first = await confirmSkillDraft(initial.id);
      expect(first.success).toBe(true);
      const installed = await fs.readFile(first.skillPath!, 'utf8');
      const header = installed.slice(0, installed.indexOf('\n---\n') + 5);
      expect(header).toContain('source: telemetry-distilled');
      const edited = Buffer.from(`${header}\nMy own replacement instructions.\r\n`);
      if (when === 'before listing') await fs.writeFile(first.skillPath!, edited);
      const next = (await enqueueSkillDraft(makeDraftInput({
        patternKey: 'Grep → Read → Edit (refined)',
        timestamp: initial.createdAt + 1,
        description: 'Refined source change workflow',
      })))!;
      const [listed] = await listSkillDrafts();
      if (when === 'during confirmation') {
        expect(listed.nameConflict).toBeUndefined();
        const register = evidenceMocks.registerDistilledSkillPromotion.getMockImplementation()!;
        evidenceMocks.registerDistilledSkillPromotion.mockImplementationOnce((input) => {
          writeFileSync(first.skillPath!, edited);
          return register(input);
        });
      }

      const result = await confirmSkillDraft(next.id);

      expect(await fs.readFile(first.skillPath!)).toEqual(edited);
      expect(result).toEqual({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
      expect(await listSkillDrafts()).toMatchObject([{ id: next.id, status: 'pending', nameConflict: true }]);
      if (when === 'before listing') {
        expect(listed.nameConflict).toBe(true);
        expect(evidenceMocks.registerDistilledSkillPromotion).toHaveBeenCalledTimes(1);
      }
    });

    it('keeps a marked install when its acceptance record cannot prove the installed bytes', async () => {
      const initial = (await enqueueSkillDraft(makeDraftInput()))!;
      const first = await confirmSkillDraft(initial.id);
      expect(first.success).toBe(true);
      const installed = await fs.readFile(first.skillPath!);
      await fs.writeFile(path.join(getSkillDraftsDir(), 'accepted.json'), JSON.stringify([
        { patternKey: initial.patternKey, skillName: initial.name, acceptedAt: initial.createdAt },
      ]));
      expect(await enqueueSkillDraft(makeDraftInput())).toBeNull();
      const next = (await enqueueSkillDraft(makeDraftInput({
        patternKey: 'refined', timestamp: initial.createdAt + 1,
      })))!;
      expect(await listSkillDrafts()).toMatchObject([{ id: next.id, nameConflict: true }]);
      expect(await confirmSkillDraft(next.id)).toEqual({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
      expect(await fs.readFile(first.skillPath!)).toEqual(installed);
      expect(evidenceMocks.registerDistilledSkillPromotion).toHaveBeenCalledTimes(1);
    });

    it.each(['active', 'retired', 'edited'])('backs up a pre-upgrade install only on explicit confirmation (%s)', async (state) => {
      const initial = (await enqueueSkillDraft(makeDraftInput()))!;
      const first = await confirmSkillDraft(initial.id);
      expect(first.success).toBe(true);
      const target = first.skillPath!;
      await fs.writeFile(path.join(getSkillDraftsDir(), 'accepted.json'), JSON.stringify([
        { patternKey: initial.patternKey, skillName: initial.name, acceptedAt: initial.createdAt },
      ]));
      if (state === 'retired') {
        evidenceMocks.recordDistilledSkillVote.mockReturnValueOnce({
          changed: true, action: 'retire',
          record: { skillName: initial.name, status: 'retired', importanceCount: 0 },
        });
        await recordDistilledSkillFeedback({ skillName: initial.name, feedbackId: 'retire', rating: -1 });
        expect(disableSkill).toHaveBeenCalledWith(initial.name);
      }
      if (state === 'edited') await fs.appendFile(target, '\nMy instructions.\r\n');
      const before = await fs.readFile(target);
      const next = (await enqueueSkillDraft(makeDraftInput({
        patternKey: 'next', timestamp: initial.createdAt + 1, description: 'Revised workflow',
      })))!;
      const [listed] = await listSkillDrafts();
      const conflict = { success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' };
      expect(await confirmSkillDraft(next.id)).toEqual(conflict);
      expect(await fs.readFile(target)).toEqual(before);
      expect(listed).toMatchObject({ nameConflict: true, backupRevision: expect.any(String) });
      expect(await confirmSkillDraft(next.id, undefined, { backupAndReplace: 'stale' })).toEqual(conflict);
      expect(await fs.readFile(target)).toEqual(before);
      const result = await confirmSkillDraft(next.id, undefined, { backupAndReplace: listed.backupRevision! });
      expect(result.success).toBe(true);
      expect(await fs.readFile(result.backupPath!)).toEqual(before);
      expect(await fs.readFile(target, 'utf8')).toContain('Revised workflow');
      expect(await listSkillDrafts()).toEqual([]);
    });

    it('restores the user save at the rename boundary and refuses the update', async () => {
      const initial = (await enqueueSkillDraft(makeDraftInput()))!;
      const first = await confirmSkillDraft(initial.id);
      expect(first.success).toBe(true);
      const target = first.skillPath!;
      const saved = Buffer.concat([await fs.readFile(target), Buffer.from('\nSaved after the last read.\r\n')]);
      const next = (await enqueueSkillDraft(makeDraftInput({
        patternKey: 'next', timestamp: initial.createdAt + 1, description: 'Revised workflow',
      })))!;
      const rename = vi.mocked(fs.rename).getMockImplementation()!;
      vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
        await fs.writeFile(target, saved);
        await rename(from, to);
      });
      const result = await confirmSkillDraft(next.id);
      await expect(fs.stat(path.join(getSkillDraftsDir(), next.id, 'installing.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fs.readFile(target)).toEqual(saved);
      expect(result).toEqual({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
      expect(await listSkillDrafts()).toMatchObject([{ id: next.id, nameConflict: true, status: 'pending' }]);
    });

    it.each([false, true])('preserves a second save at the claimed path (hard links unavailable: %s)', async (noLink) => {
      const initial = (await enqueueSkillDraft(makeDraftInput()))!;
      const first = await confirmSkillDraft(initial.id);
      const target = first.skillPath!;
      const before = await fs.readFile(target);
      const next = (await enqueueSkillDraft(makeDraftInput({
        patternKey: 'next', timestamp: initial.createdAt + 1, description: 'Revised workflow',
      })))!;
      const rename = vi.mocked(fs.rename).getMockImplementation()!;
      vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
        await rename(from, to);
        await fs.writeFile(target, 'Another save', { flag: 'wx' });
      });
      if (noLink) vi.mocked(fs.link).mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENOTSUP' }));
      expect(await confirmSkillDraft(next.id)).toEqual({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
      expect(await fs.readFile(target, 'utf8')).toBe('Another save');
      const folder = path.dirname(target);
      const backup = (await fs.readdir(folder)).find(file => file.startsWith('backup-'))!;
      expect(await fs.readFile(path.join(folder, backup, 'original.md'))).toEqual(before);
      expect(await listSkillDrafts()).toMatchObject([{ id: next.id, nameConflict: true }]);
    });

    it.each([false, true])('updates a same-origin distilled install (soft-retired: %s)', async (retire) => {
      const initial = (await enqueueSkillDraft(makeDraftInput()))!;
      const first = await confirmSkillDraft(initial.id);
      expect(first.success).toBe(true);
      const installed = await fs.readFile(first.skillPath!, 'utf-8');

      if (retire) {
        evidenceMocks.recordDistilledSkillVote.mockReturnValueOnce({
          changed: true,
          action: 'retire',
          record: { skillName: initial.name, status: 'retired', importanceCount: 0 },
        });
        await recordDistilledSkillFeedback({ skillName: initial.name, feedbackId: 'retire', rating: -1 });
        expect(disableSkill).toHaveBeenCalledWith(initial.name);
        expect(await fs.readFile(first.skillPath!, 'utf-8')).toBe(installed);
      }

      const next = (await enqueueSkillDraft(makeDraftInput({
        patternKey: 'Grep → Read → Edit (refined)',
        timestamp: initial.createdAt + 1,
        description: 'Refined source change workflow',
      })))!;
      const [listed] = await listSkillDrafts();
      expect(listed).toMatchObject({ id: next.id });
      expect(listed.nameConflict).toBeUndefined();
      expect(await confirmSkillDraft(next.id)).toEqual(first);
      expect(await fs.readFile(first.skillPath!, 'utf-8')).toContain('Refined source change workflow');
      expect(await listSkillDrafts()).toEqual([]);
      expect(evidenceMocks.registerDistilledSkillPromotion).toHaveBeenCalledTimes(2);
    });

    it('should move SKILL.md into user skills dir and remove draft', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput());
      const result = await confirmSkillDraft(meta!.id);

      expect(result.success).toBe(true);
      expect(result.skillPath).toBe(path.join(tmpDir, 'skills', 'source-change-workflow', 'SKILL.md'));

      const installed = await fs.readFile(result.skillPath!, 'utf-8');
      expect(installed).toContain('name: source-change-workflow');

      // 草稿目录被清掉
      const drafts = await listSkillDrafts();
      expect(drafts).toHaveLength(0);
    });

    it('should fail for unknown draft id', async () => {
      const result = await confirmSkillDraft('nonexistent');
      expect(result.success).toBe(false);
      expect(result.error).toContain('not found');
    });

    it('rejects promotion when a draft has neither machine metadata nor semantic [IF]', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput({
        toolSequence: [],
        exampleSteps: [],
        body: '[IF]\n\n## 使用方法\n\n直接执行这套流程。',
      }));

      const result = await confirmSkillDraft(meta!.id);

      expect(result.success).toBe(false);
      expect(result.error).toContain('适用条件');
      expect(await listSkillDrafts()).toHaveLength(1);
      await expect(fs.access(path.join(tmpDir, 'skills'))).rejects.toThrow();
    });

    it('allows promotion when a semantic [IF] draft also contains a caution command', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput({
        toolSequence: [],
        exampleSteps: [],
        body: '[IF 当前任务需要清理工作区] 适用。\n\n## 使用方法\n\ngit clean -fd\n',
      }));

      const result = await confirmSkillDraft(meta!.id);
      expect(result.success).toBe(true);
    });

    it('allows promotion when a draft has a semantic [IF] boundary', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput({
        toolSequence: [],
        exampleSteps: [],
        body: '[IF 当前任务需要修改源码] 适用。\n\n## 使用方法\n\n执行这套流程。',
      }));

      const result = await confirmSkillDraft(meta!.id);

      expect(result.success).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // 拒绝 + ledger
  // --------------------------------------------------------------------------

  describe('rejectSkillDraft', () => {
    it('在冷却期内阻止、到期后允许，并兼容旧字符串拒绝账本', async () => {
      const now = 1_800_000_000_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      const ledgerPath = path.join(getSkillDraftsDir(), 'rejected.json');

      try {
        await fs.mkdir(getSkillDraftsDir(), { recursive: true });
        await fs.writeFile(ledgerPath, JSON.stringify([{
          patternKey: 'within-cooldown',
          rejectedAt: now - SKILL_REVIEW.REJECTION_COOLDOWN_MS + 1,
        }]), 'utf-8');
        expect(await enqueueSkillDraft(makeDraftInput({
          patternKey: 'within-cooldown',
          timestamp: now,
        }))).toBeNull();

        await fs.writeFile(ledgerPath, JSON.stringify([{
          patternKey: 'expired-cooldown',
          rejectedAt: now - SKILL_REVIEW.REJECTION_COOLDOWN_MS - 1,
        }]), 'utf-8');
        expect(await enqueueSkillDraft(makeDraftInput({
          patternKey: 'expired-cooldown',
          timestamp: now + 1,
        }))).not.toBeNull();

        await fs.writeFile(ledgerPath, JSON.stringify(['legacy-rejection']), 'utf-8');
        expect(await enqueueSkillDraft(makeDraftInput({
          patternKey: 'legacy-rejection',
          timestamp: now + 2,
        }))).toBeNull();
      } finally {
        clock.mockRestore();
      }
    });

    it('should delete draft and block the same patternKey during cooldown', async () => {
      const meta = await enqueueSkillDraft(makeDraftInput());
      const result = await rejectSkillDraft(meta!.id);
      expect(result.success).toBe(true);

      expect(await listSkillDrafts()).toHaveLength(0);

      // 同一模式不再入队
      const again = await enqueueSkillDraft(makeDraftInput({ timestamp: 1717300002000 }));
      expect(again).toBeNull();

      // skills 目录始终没有被写入
      await expect(fs.access(path.join(tmpDir, 'skills'))).rejects.toThrow();
    });

    it('should fail for unknown draft id', async () => {
      const result = await rejectSkillDraft('nonexistent');
      expect(result.success).toBe(false);
    });
  });
});
