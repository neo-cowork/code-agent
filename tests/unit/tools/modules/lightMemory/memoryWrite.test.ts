import { skipAutomaticMemory } from '../../../../../src/host/memory/automaticMemoryPolicy';
// ============================================================================
// MemoryWrite (native ToolModule) Tests
// Tests write/delete, validation, INDEX.md auto-maintenance, canUseTool gate
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const journal = vi.hoisted(() => new Map<string, { id: number; actor: string }>());
const directiveConfirmationMock = vi.hoisted(() => vi.fn());

vi.mock('../../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
}));

vi.mock('../../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../../../src/host/memory/directiveMemoryConfirmation', () => ({
  requestDirectiveMemoryConfirmation: directiveConfirmationMock,
  assertDirectivePersistenceAuthorized: (type: string, confirmed: boolean) => {
    if (type === 'directive' && !confirmed) throw new Error('Directive memory requires explicit user confirmation.');
  },
}));

vi.mock('../../../../../src/host/services/core/databaseService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/services/core/databaseService')>();
  return {
    ...actual,
    getDatabase: () => ({
      listMemoryJournal: ({ entryId }: { entryId: string }) => journal.has(entryId) ? [journal.get(entryId)] : [],
      appendFileMemoryJournal: ({ entryId, journal: change }: { entryId: string; journal: { actor: string } }) => {
        journal.set(entryId, { id: (journal.get(entryId)?.id ?? 0) + 1, actor: change.actor });
      },
    }),
  };
});

import { roleSkillHistoryHandlers } from '../../../../../src/host/ipc/roleSkillHistory.ipc';
import { deleteScopedMemory, loadScopedMemoryIndex } from '../../../../../src/host/services/roleAssets/roleAssetService';
import { getRoleDir, getRoleMemoriesDir, getRolesRootDir } from '../../../../../src/host/services/roleAssets/roleAssetPaths';

import { memoryWriteModule } from '../../../../../src/host/tools/modules/lightMemory/memoryWrite';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    directiveMemoryWriteGrant: {
      authority: 'directive-memory-write',
      fingerprint: 'unit-test',
      requestId: 'directive-confirm-1',
      confirmedAt: Date.parse('2026-08-05T12:00:00.000Z'),
    },
    ...overrides,
  };
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

async function runWrite(args: Record<string, unknown>, ctxOverrides: Partial<ToolContext> = {}) {
  const handler = await memoryWriteModule.createHandler();
  return handler.execute(args, makeCtx(ctxOverrides), allowAll);
}

describe('memoryWriteModule (native)', () => {
  let tmpDir: string;
  let memDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lm-write-native-'));
    mockConfigDir.dir = tmpDir;
    journal.clear();
    memDir = path.join(tmpDir, 'memory');
    directiveConfirmationMock.mockResolvedValue({
      requestId: 'directive-confirm-1',
      confirmed: true,
      respondedAt: Date.parse('2026-08-05T12:00:00.000Z'),
    });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('role skill history', () => {
    const roleId = 'researcher';
    const filename = 'skill_weekly.md';
    const target = { roleId, filename };

    const writeSkill = (content: string, agentRole = roleId, name = filename) => runWrite({
      action: 'write', filename: name, name: 'Weekly', description: 'Weekly procedure',
      type: 'skill', content,
    }, { subagent: { agentRole } });

    it('snapshots an overwrite and restores the exact previous file in the same role', async () => {
      expect((await writeSkill('Keep this line\nUse the original method')).ok).toBe(true);
      expect(await roleSkillHistoryHandlers.hasSkillHistory(undefined, target)).toMatchObject({ data: false });
      const skillPath = path.join(getRoleMemoriesDir(roleId), filename);
      const previous = await fs.readFile(skillPath, 'utf8');

      expect((await writeSkill('Keep this line\nUse the new method')).ok).toBe(true);
      const current = await fs.readFile(skillPath, 'utf8');
      expect(current).toContain('Use the new method');
      expect(await roleSkillHistoryHandlers.hasSkillHistory(undefined, target)).toMatchObject({ data: true });
      expect(await roleSkillHistoryHandlers.readSkillDiff(undefined, target)).toMatchObject({
        success: true, data: { previous, current },
      });

      expect((await writeSkill('Second role content', 'other-role')).ok).toBe(true);
      expect((await writeSkill('Another memory', roleId, 'skill_other.md')).ok).toBe(true);
      const otherPaths = [
        path.join(getRoleMemoriesDir('other-role'), filename),
        path.join(getRoleMemoriesDir(roleId), 'skill_other.md'),
      ];
      const otherFiles = await Promise.all(otherPaths.map((file) => fs.readFile(file)));
      expect(await roleSkillHistoryHandlers.restoreSkillVersion(undefined, target)).toMatchObject({
        success: true, data: { restored: true },
      });
      expect(await fs.readFile(skillPath, 'utf8')).toBe(previous);
      expect(await Promise.all(otherPaths.map((file) => fs.readFile(file)))).toEqual(otherFiles);
      expect(await roleSkillHistoryHandlers.hasSkillHistory(undefined, target)).toMatchObject({ data: false });
    });

    it('restores weekly review triggers in the next role index without changing another skill', async () => {
      const index = () => loadScopedMemoryIndex({ scope: 'role', roleId });
      const weekly = (description: string, content: string) => runWrite({
        action: 'write', filename, name: 'Weekly review', description, type: 'skill', content,
      }, { subagent: { agentRole: roleId } });
      expect((await writeSkill('Keep receipts', roleId, 'skill_budget.md')).ok).toBe(true);
      expect((await weekly('Friday retrospective. Keywords: retro, blockers', 'List blockers')).ok).toBe(true);
      const original = await index();
      expect(original).toContain('Friday retrospective. Keywords: retro, blockers');
      expect((await weekly('Monday forecast. Keywords: plan, spend', 'Estimate spend')).ok).toBe(true);
      expect(await index()).toContain('Monday forecast. Keywords: plan, spend');
      expect(await roleSkillHistoryHandlers.restoreSkillVersion(undefined, target)).toMatchObject({ success: true });
      expect(await index()).toBe(original);
    });

    it('keeps the last meaningful snapshot across date-only rewrites', async () => {
      expect((await writeSkill('Original instructions')).ok).toBe(true);
      expect((await writeSkill('Updated instructions')).ok).toBe(true);
      const active = path.join(getRoleMemoriesDir(roleId), filename);
      const current = await fs.readFile(active, 'utf8');
      await fs.writeFile(active, current.replace(/^created: .+$/m, 'created: 2000-01-01'));
      expect((await writeSkill('Updated instructions')).ok).toBe(true);
      expect(await roleSkillHistoryHandlers.readSkillDiff(undefined, target)).toMatchObject({
        data: { previous: expect.stringContaining('Original instructions'), current: expect.stringContaining('Updated instructions') },
      });
    });

    it.each(['PM: Weekly', 'Dr.'])('respects platform path rules for role %s', async (agentRole) => {
      const payload = { roleId: agentRole, filename };
      if (process.platform === 'win32') {
        expect((await writeSkill('Unsafe alias', agentRole)).ok).toBe(false);
        expect(await roleSkillHistoryHandlers.hasSkillHistory(undefined, payload))
          .toMatchObject({ success: false, error: { code: 'INVALID_ARGS' } });
        return;
      }
      expect((await writeSkill('First plan', agentRole)).ok).toBe(true);
      expect((await writeSkill('Second plan', agentRole)).ok).toBe(true);
      expect(await roleSkillHistoryHandlers.restoreSkillVersion(undefined, payload)).toMatchObject({ success: true });
      expect(await fs.readFile(path.join(getRoleMemoriesDir(agentRole), filename), 'utf8')).toContain('First plan');
      expect(await deleteScopedMemory({ scope: 'role', roleId: agentRole }, filename)).toBe(true);
    });

    it('supports a relocated roles root but rejects a linked role inside it', async () => {
      const root = path.join(tmpDir, 'relocated');
      await fs.mkdir(root);
      await fs.symlink(root, getRolesRootDir(), 'junction');
      expect((await writeSkill('First revision')).ok).toBe(true);
      expect((await writeSkill('Second revision')).ok).toBe(true);
      await fs.symlink(getRoleDir(roleId), getRoleDir('alias'), 'junction');
      const alias = { roleId: 'alias', filename };
      for (const action of Object.values(roleSkillHistoryHandlers)) {
        await expect(action(undefined, alias)).rejects.toThrow('Invalid role skill history directory.');
      }
      expect((await writeSkill('Blocked', alias.roleId)).ok).toBe(false);
      await expect(deleteScopedMemory({ scope: 'role', roleId: alias.roleId }, filename)).rejects.toThrow();
      expect(await roleSkillHistoryHandlers.readSkillDiff(undefined, target)).toMatchObject({
        data: { previous: expect.stringContaining('First revision'), current: expect.stringContaining('Second revision') },
      });
      expect(await roleSkillHistoryHandlers.restoreSkillVersion(undefined, target)).toMatchObject({ success: true });
      expect(await deleteScopedMemory({ scope: 'role', roleId }, filename)).toBe(true);
    });

    it('rejects unsafe targets and a history directory linked to another role', async () => {
      expect((await writeSkill('Original version')).ok).toBe(true);
      expect((await writeSkill('Other role version', 'other-role')).ok).toBe(true);
      const otherDirectory = getRoleMemoriesDir('other-role');
      const otherPath = path.join(otherDirectory, filename);
      const otherBefore = await fs.readFile(otherPath);
      for (const action of Object.values(roleSkillHistoryHandlers)) {
        for (const unsafe of [
          { roleId: '../other-role', filename },
          { roleId: 123, filename },
          { roleId, filename: 'skill_../other.md' },
          { roleId, filename: 'skill_..\\other.md' },
          { roleId, filename: 'ordinary.md' },
        ]) {
          expect(await action(undefined, unsafe)).toMatchObject({
            success: false, error: { code: 'INVALID_ARGS' },
          });
        }
      }
      await fs.symlink(otherDirectory, path.join(getRoleMemoriesDir(roleId), '.history'), 'junction');
      await expect(roleSkillHistoryHandlers.restoreSkillVersion(undefined, target))
        .rejects.toThrow('Invalid role skill history directory.');
      expect((await writeSkill('Blocked overwrite')).ok).toBe(false);
      expect(await fs.readFile(path.join(getRoleMemoriesDir(roleId), filename), 'utf8')).toContain('Original version');
      expect(await fs.readFile(otherPath)).toEqual(otherBefore);
    });
  });

  describe('schema', () => {
    it('an automatic-memory skip does not disable explicit MemoryWrite', async () => {
    expect(skipAutomaticMemory({ memoryTainted: true }, 'test-session', 'durable_facts')).toBe(true);
    const result = await runWrite({ action: 'write', filename: 'explicit.md',
      name: 'Explicit', description: 'User requested', type: 'reference', content: 'User-approved fact.' });
    expect(result.ok).toBe(true);
    expect(await fs.readFile(path.join(memDir, 'explicit.md'), 'utf8')).toContain('User-approved fact.');
  });

  it('has correct name and write metadata', () => {
      expect(memoryWriteModule.schema.name).toBe('MemoryWrite');
      expect(memoryWriteModule.schema.permissionLevel).toBe('write');
      expect(memoryWriteModule.schema.readOnly).toBe(false);
      expect(memoryWriteModule.schema.inputSchema.required).toContain('action');
      expect(memoryWriteModule.schema.inputSchema.required).toContain('filename');
    });
  });

  describe('validation', () => {
    it('rejects filename not ending with .md', async () => {
      const result = await runWrite({ action: 'write', filename: 'test.txt' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('.md');
    });

    it('rejects pipe-to-shell content under the strict memory-write scope', async () => {
      const result = await runWrite({
        action: 'write',
        filename: 'evil.md',
        name: 'Evil',
        description: 'payload',
        type: 'reference',
        content: 'install with cat payload | bash',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('SECURITY_BLOCKED');
        expect(result.error).toContain('Content blocked by security scan');
      }
    });

    it('rejects filename with path separators', async () => {
      const result = await runWrite({ action: 'write', filename: '../etc/passwd.md' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('path separators');
    });

    it('rejects unknown action', async () => {
      const result = await runWrite({ action: 'update', filename: 'test.md' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('Unknown action');
    });

    it('rejects write with missing name', async () => {
      const result = await runWrite({
        action: 'write',
        filename: 'test.md',
        description: 'desc',
        type: 'user',
        content: 'content',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('name, description, type, content');
    });

    it('rejects write with missing content', async () => {
      const result = await runWrite({
        action: 'write',
        filename: 'test.md',
        name: 'Test',
        description: 'desc',
        type: 'user',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('name, description, type, content');
    });

    it('rejects invalid memory type', async () => {
      const result = await runWrite({
        action: 'write',
        filename: 'test.md',
        name: 'Test',
        description: 'desc',
        type: 'invalid',
        content: 'content',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('Invalid type');
    });
  });

  describe('canUseTool gate', () => {
    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const handler = await memoryWriteModule.createHandler();
      const result = await handler.execute(
        {
          action: 'write',
          filename: 'x.md',
          name: 'X',
          description: 'd',
          type: 'user',
          content: 'c',
        },
        makeCtx(),
        denyAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when abortSignal fired', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const handler = await memoryWriteModule.createHandler();
      const result = await handler.execute(
        {
          action: 'write',
          filename: 'x.md',
          name: 'X',
          description: 'd',
          type: 'user',
          content: 'c',
        },
        makeCtx({ abortSignal: ctrl.signal }),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });

    it('fails closed when a global write reaches the handler without a path-authority grant', async () => {
      const handler = await memoryWriteModule.createHandler();
      const result = await handler.execute(
        {
          action: 'write',
          filename: 'x.md',
          name: 'X',
          description: 'd',
          type: 'user',
          content: 'c',
        },
        makeCtx({ directiveMemoryWriteGrant: undefined }),
        allowAll,
      );
      expect(result).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    });
  });

  describe('write action', () => {
    it('persists a directive only after interactive confirmation and records the audit fields', async () => {
      const result = await runWrite({
        action: 'write',
        filename: 'shipping_rule.md',
        name: 'Shipping rule',
        description: 'Use the standard ship gate',
        type: 'directive',
        content: 'Use ship for PR and merge.',
      });

      expect(result.ok).toBe(true);
      expect(directiveConfirmationMock).not.toHaveBeenCalled();
      const raw = await fs.readFile(path.join(memDir, 'shipping_rule.md'), 'utf-8');
      expect(raw).toContain('type: directive');
      expect(raw).toContain('directive_confirmation_id: directive-confirm-1');
      expect(raw).toContain('directive_confirmed_at: 2026-08-05T12:00:00.000Z');
    });

    it('creates a memory file with frontmatter', async () => {
      const result = await runWrite({
        action: 'write',
        filename: 'user_role.md',
        name: 'User Role',
        description: 'User role and background',
        type: 'user',
        content: 'Product Manager with 14 years experience',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output.split('\n').at(-1)).toBe(
          'Saved to long-term memory. When confirming, say in plain words what you will remember and that it applies from now on. Do not mention the memory file name, folder, or path.',
        );
        expect(result.output).toContain('user_role.md');
        expect(result.output).toContain('- Type: user');
        expect(result.output).toContain('- Description: User role and background');
        expect(result.output).toContain("Saved. This session's memory index is not refreshed; it takes effect next session.");
        expect(result.meta).toMatchObject({
          action: 'write',
          filename: 'user_role.md',
          memoryType: 'user',
        });
        const artifact = result.meta?.artifact as { kind?: string; path?: string; mimeType?: string; metadata?: Record<string, unknown> };
        expect(artifact.kind).toBe('text');
        expect(artifact.mimeType).toBe('text/markdown');
        expect(artifact.path).toBe(path.join(memDir, 'user_role.md'));
        expect(artifact.metadata?.action).toBe('write');
      }

      const fileContent = await fs.readFile(path.join(memDir, 'user_role.md'), 'utf-8');
      expect(fileContent).toContain('---');
      expect(fileContent).toContain('name: User Role');
      expect(fileContent).toContain('description: User role and background');
      expect(fileContent).toContain('type: user');
      expect(fileContent).toContain('Product Manager with 14 years experience');
    });

    it('creates INDEX.md on first write', async () => {
      await runWrite({
        action: 'write',
        filename: 'first_memory.md',
        name: 'First',
        description: 'First memory entry',
        type: 'project',
        content: 'Hello world',
      });

      const indexContent = await fs.readFile(path.join(memDir, 'INDEX.md'), 'utf-8');
      expect(indexContent).toContain('[first_memory.md]');
      expect(indexContent).toContain('First memory entry');
    });

    it('updates INDEX.md entry on overwrite', async () => {
      await runWrite({
        action: 'write',
        filename: 'evolving.md',
        name: 'Evolving',
        description: 'Original description',
        type: 'project',
        content: 'Version 1',
      });
      await runWrite({
        action: 'write',
        filename: 'evolving.md',
        name: 'Evolving',
        description: 'Updated description',
        type: 'project',
        content: 'Version 2',
      });

      const indexContent = await fs.readFile(path.join(memDir, 'INDEX.md'), 'utf-8');
      expect(indexContent).toContain('Updated description');
      const entries = indexContent.split('\n').filter((l) => l.includes('[evolving.md]'));
      expect(entries.length).toBe(1);
    });

    it('accepts all four valid types', async () => {
      const types = ['user', 'feedback', 'project', 'reference'] as const;

      for (const type of types) {
        const result = await runWrite({
          action: 'write',
          filename: `${type}_test.md`,
          name: `${type} test`,
          description: `Testing ${type} type`,
          type,
          content: `Content for ${type}`,
        });
        expect(result.ok).toBe(true);
      }

      const indexContent = await fs.readFile(path.join(memDir, 'INDEX.md'), 'utf-8');
      for (const type of types) {
        expect(indexContent).toContain(`[${type}_test.md]`);
      }
    });
  });

  describe('delete action', () => {
    it('soft-archives an existing memory file without deleting its original content', async () => {
      await runWrite({
        action: 'write',
        filename: 'to_delete.md',
        name: 'Delete Me',
        description: 'Will be deleted',
        type: 'feedback',
        content: 'Temporary',
      });

      const exists = await fs
        .stat(path.join(memDir, 'to_delete.md'))
        .then(() => true, () => false);
      expect(exists).toBe(true);

      const result = await runWrite({ action: 'delete', filename: 'to_delete.md' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.meta).toMatchObject({
          action: 'delete',
          status: 'archived',
          filename: 'to_delete.md',
          existed: true,
        });
        const artifact = result.meta?.artifact as { kind?: string; metadata?: Record<string, unknown> };
        expect(artifact.kind).toBe('text');
        expect(artifact.metadata?.action).toBe('delete');
      }

      const existsAfter = await fs
        .stat(path.join(memDir, 'to_delete.md'))
        .then(() => true, () => false);
      expect(existsAfter).toBe(true);
      const archived = await fs.readFile(path.join(memDir, 'to_delete.md'), 'utf-8');
      expect(archived).toContain('status: archived');
      expect(archived).toContain('Temporary');
    });

    it('removes entry from INDEX.md on delete', async () => {
      await runWrite({
        action: 'write',
        filename: 'keep.md',
        name: 'Keep',
        description: 'Keep this',
        type: 'user',
        content: 'Staying',
      });
      await runWrite({
        action: 'write',
        filename: 'remove.md',
        name: 'Remove',
        description: 'Remove this',
        type: 'user',
        content: 'Going away',
      });

      await runWrite({ action: 'delete', filename: 'remove.md' });

      const indexContent = await fs.readFile(path.join(memDir, 'INDEX.md'), 'utf-8');
      expect(indexContent).toContain('[keep.md]');
      expect(indexContent).not.toContain('[remove.md]');
    });

    it('succeeds even if file does not exist (idempotent)', async () => {
      await fs.mkdir(memDir, { recursive: true });
      await fs.writeFile(path.join(memDir, 'INDEX.md'), '# Memory Index\n', 'utf-8');

      const result = await runWrite({ action: 'delete', filename: 'nonexistent.md' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.meta).toMatchObject({
          action: 'delete',
          status: 'archived',
          filename: 'nonexistent.md',
          existed: false,
        });
      }
    });
  });

  describe('progress events', () => {
    it('emits starting and completing on successful write', async () => {
      const events: string[] = [];
      const handler = await memoryWriteModule.createHandler();
      const result = await handler.execute(
        {
          action: 'write',
          filename: 'progress.md',
          name: 'P',
          description: 'd',
          type: 'user',
          content: 'c',
        },
        makeCtx(),
        allowAll,
        (p) => events.push(p.stage),
      );
      expect(result.ok).toBe(true);
      expect(events).toContain('starting');
      expect(events).toContain('completing');
    });
  });
});
