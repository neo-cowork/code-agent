import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import type { MemoryRecord } from '../../../src/host/services/core/repositories';
import type { CanUseToolFn, Logger, ToolContext } from '../../../src/host/protocol/tools';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const mockDb = vi.hoisted(() => ({ current: null as MemoryDb | null }));
const mockUiLanguage = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: mockUiLanguage.value } }) }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => {
    if (!mockDb.current) throw new Error('test database is not ready');
    return mockDb.current;
  },
}));

import { proposeProjectMemoryModule } from '../../../src/host/tools/modules/lightMemory/proposeProjectMemory';
import { draftEntryId } from '../../../src/host/memory/projectMemoryDraft';
import { BUILTIN_PROMPT_COMMANDS } from '../../../src/shared/commands/builtinPromptCommands';
import { listUnifiedMemoryEntries } from '../../../src/host/memory/memoryEntryRuntime';

class MemoryDb {
  records: MemoryRecord[] = [];

  listMemories(): MemoryRecord[] {
    return [...this.records];
  }

  findMemoryByEntryId(entryId: string): MemoryRecord | null {
    return this.records.find((record) => (record.metadata as { memoryEntry?: { id?: string } } | null)?.memoryEntry?.id === entryId) ?? null;
  }

  listMemoriesWithInjectionFeedback(): MemoryRecord[] {
    return this.records.filter((record) => (record.metadata as Record<string, unknown> | null)?.injectionFeedback !== undefined);
  }

  createMemory(data: Omit<MemoryRecord, 'id' | 'accessCount' | 'createdAt' | 'updatedAt'>): MemoryRecord {
    const record: MemoryRecord = {
      id: `db-${this.records.length + 1}`,
      ...data,
      accessCount: 0,
      createdAt: 1000,
      updatedAt: 1000,
    };
    this.records.push(record);
    return record;
  }

  updateMemory(id: string, updates: Partial<MemoryRecord>): MemoryRecord | null {
    const index = this.records.findIndex((record) => record.id === id);
    if (index < 0) return null;
    this.records[index] = { ...this.records[index], ...updates, updatedAt: 2000 };
    return this.records[index];
  }
}

const allow: CanUseToolFn = async () => ({ allow: true });

function toolContext(workingDir: string): ToolContext {
  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return {
    sessionId: 'test-session',
    workingDir,
    abortSignal: new AbortController().signal,
    logger,
  } as ToolContext;
}

async function write(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

async function draftFiles(): Promise<string[]> {
  return (await fs.readdir(path.join(mockConfigDir.dir, 'memory')))
    .filter((file) => file.startsWith('initmem-') && file.endsWith('.md'))
    .sort();
}

describe('ProposeProjectMemory', () => {
  let configDir: string;
  let projectDir: string;

  beforeEach(async () => {
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'propose-memory-neo-'));
    projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'propose-memory-src-'));
    mockConfigDir.dir = configDir;
    mockDb.current = new MemoryDb();
    mockUiLanguage.value = 'zh';
    await write(path.join(projectDir, 'notes.md'), 'Household expense notes.\n');
  });

  afterEach(async () => {
    await fs.rm(configDir, { recursive: true, force: true });
    await fs.rm(projectDir, { recursive: true, force: true });
  });

  it('writes a candidate and never an active memory', async () => {
    const handler = await proposeProjectMemoryModule.createHandler();
    const result = await handler.execute({
      topic: 'purpose',
      summary: 'Household expense notes',
      content: 'This folder tracks household expenses in plain notes.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output).toContain('「用途」草稿已保存，等待确认。');
    expect(result.output).toContain('仍待确认，需在设置→记忆页确认才生效');
    expect(result.output).not.toContain('已生效');
    expect(result.meta).toMatchObject({ outcome: 'written', status: 'candidate', topic: 'purpose' });

    const files = await draftFiles();
    expect(files).toHaveLength(1);
    const raw = await fs.readFile(path.join(configDir, 'memory', files[0]), 'utf8');
    expect(raw).toContain('status: candidate');
    expect(raw).not.toContain('status: active');
    expect(raw).toContain('This folder tracks household expenses in plain notes.');

    const db = mockDb.current!;
    expect(db.records).toHaveLength(1);
    expect(db.records[0].status).toBe('candidate');
    const unified = await listUnifiedMemoryEntries(db);
    const drafted = unified.entries.filter((entry) => entry.id.startsWith('initmem_'));
    expect(drafted).toHaveLength(1);
    expect(drafted[0].status).toBe('candidate');
    expect(drafted[0].kind).toBe('project');
    expect(drafted[0].scope).toBe('project');
  });

  it('writes the light-file candidate when the host database is not initialized', async () => {
    const db = mockDb.current!;
    db.listMemories = () => {
      throw new Error('Database not initialized');
    };
    const handler = await proposeProjectMemoryModule.createHandler();
    const result = await handler.execute({
      topic: 'purpose',
      summary: 'Household expense notes',
      content: 'This folder tracks household expenses in plain notes.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output).toContain('「用途」草稿已保存，等待确认。');
    const files = await draftFiles();
    expect(files).toHaveLength(1);
    const raw = await fs.readFile(path.join(configDir, 'memory', files[0]), 'utf8');
    expect(raw).toContain('status: candidate');
    expect(raw).not.toContain('status: active');
    expect(db.records).toHaveLength(0);

    const again = await handler.execute({
      topic: 'purpose',
      summary: 'replacement',
      content: 'This replacement must not be stored.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.output).toContain('「用途」草稿已存在，未覆盖。');
    expect(again.output).toContain('仍待确认，需在设置→记忆页确认才生效');
    expect(again.output).toContain('This folder tracks household expenses in plain notes.');
    expect(again.output).not.toContain('This replacement must not be stored.');
  });

  it('returns the existing content on the same key and leaves the file unchanged', async () => {
    const handler = await proposeProjectMemoryModule.createHandler();
    const first = await handler.execute({
      topic: 'key-files',
      summary: 'Notes file',
      content: 'notes.md — household expense notes.',
      sources: ['./notes.md'],
    }, toolContext(projectDir), allow);
    expect(first.ok).toBe(true);

    const files = await draftFiles();
    expect(files).toHaveLength(1);
    const filePath = path.join(configDir, 'memory', files[0]);
    const before = await fs.readFile(filePath);
    const recordsBefore = JSON.stringify(mockDb.current!.records);

    const second = await handler.execute({
      topic: 'key-files',
      summary: 'A different summary',
      content: 'This replacement must not be stored.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.output).toContain('「关键文件」草稿已存在，未覆盖。');
    expect(second.output).toContain('notes.md — household expense notes.');
    expect(second.output).not.toContain('This replacement must not be stored.');
    expect(await fs.readFile(filePath)).toEqual(before);
    expect(JSON.stringify(mockDb.current!.records)).toBe(recordsBefore);
    expect(await draftFiles()).toEqual(files);
  });

  it('does not overwrite a same-key entry that was already confirmed active', async () => {
    const handler = await proposeProjectMemoryModule.createHandler();
    await handler.execute({
      topic: 'conventions',
      summary: 'Plain sentences',
      content: 'Write amounts in plain sentences.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);

    const filePath = path.join(configDir, 'memory', (await draftFiles())[0]);
    const edited = (await fs.readFile(filePath, 'utf8')).replace('status: candidate', 'status: active');
    await fs.writeFile(filePath, edited);

    const second = await handler.execute({
      topic: 'conventions',
      summary: 'Overwrite attempt',
      content: 'Must not replace the confirmed note.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.output).toContain('「约定」草稿已存在，未覆盖。');
    expect(second.output).toContain('已生效');
    expect(second.output).not.toContain('仍待确认');
    expect(second.output).toContain('Write amounts in plain sentences.');
    const after = await fs.readFile(filePath, 'utf8');
    expect(after).toContain('status: active');
    expect(after).toContain('Write amounts in plain sentences.');
    expect(after).not.toContain('Must not replace the confirmed note.');
  });

  it('emits no English receipt words in any branch and the template keeps them out of the reply', async () => {
    const englishWords = ['candidate', 'active', 'exists', 'purpose', 'key-files', 'conventions'] as const;
    const handler = await proposeProjectMemoryModule.createHandler();

    const written = await handler.execute({
      topic: 'purpose',
      summary: 'Household notes',
      content: 'Plain household notes.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);
    expect(written.ok).toBe(true);
    if (written.ok) {
      for (const word of englishWords) expect(written.output).not.toContain(word);
    }

    const keyFilesDraft = `initmem-${draftEntryId(projectDir, 'key-files').slice('initmem_'.length)}.md`;
    const first = await handler.execute({
      topic: 'key-files',
      summary: 'Notes file',
      content: 'notes.md — household expense notes.',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);
    expect(first.ok).toBe(true);
    const draftPath = path.join(configDir, 'memory', keyFilesDraft);
    const statusSentences = {
      candidate: '仍待确认，需在设置→记忆页确认才生效',
      active: '已生效',
      rejected: '该条记忆已被拒绝，未生效',
      stale: '该条记忆已过期，未生效',
      archived: '该条记忆已归档，未生效',
    } as const;
    for (const status of Object.keys(statusSentences) as Array<keyof typeof statusSentences>) {
      const raw = await fs.readFile(draftPath, 'utf8');
      await fs.writeFile(draftPath, raw.replace(/^status: .+$/m, `status: ${status}`), 'utf8');
      const again = await handler.execute({
        topic: 'key-files',
        summary: 'Notes file',
        content: 'Must not replace the stored note.',
        sources: ['notes.md'],
      }, toolContext(projectDir), allow);
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.meta).toMatchObject({ outcome: 'exists', status });
      expect(again.output).toContain('「关键文件」草稿已存在，未覆盖。');
      expect(again.output).toContain(statusSentences[status]);
      for (const word of englishWords) expect(again.output).not.toContain(word);
    }

    // 模板同口径：参数行之外不得再出现任何英文回执词（参数行本身按精确子串豁免一次）。
    const template = BUILTIN_PROMPT_COMMANDS.find((item) => item.name === 'init-memory')?.template ?? '';
    const parameterList = 'purpose、key-files、conventions';
    expect(template.split(parameterList)).toHaveLength(2);
    const outsideParameterList = template.replace(parameterList, '');
    for (const word of englishWords) expect(outsideParameterList).not.toContain(word);
  });

  it('rejects a source outside the working folder and writes nothing', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'propose-memory-out-'));
    try {
      await write(path.join(outsideDir, 'secret.md'), 'outside\n');
      await fs.symlink(path.join(outsideDir, 'secret.md'), path.join(projectDir, 'linked.md'));
      const handler = await proposeProjectMemoryModule.createHandler();

      const escaped = await handler.execute({
        topic: 'purpose',
        summary: 'Should not save',
        content: 'Leaked from outside the folder.',
        sources: ['../secret.md'],
      }, toolContext(projectDir), allow);
      expect(escaped.ok).toBe(false);
      if (!escaped.ok) expect(escaped.error).toContain('outside the working folder');

      const absolute = await handler.execute({
        topic: 'purpose',
        summary: 'Should not save',
        content: 'Leaked from an absolute path.',
        sources: [path.join(outsideDir, 'secret.md')],
      }, toolContext(projectDir), allow);
      expect(absolute.ok).toBe(false);

      const linked = await handler.execute({
        topic: 'purpose',
        summary: 'Should not save',
        content: 'Leaked through a symlink.',
        sources: ['linked.md'],
      }, toolContext(projectDir), allow);
      expect(linked.ok).toBe(false);

      await expect(fs.readdir(path.join(configDir, 'memory'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(mockDb.current!.records).toHaveLength(0);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects empty content', async () => {
    const handler = await proposeProjectMemoryModule.createHandler();
    const result = await handler.execute({
      topic: 'purpose',
      summary: 'Empty body',
      content: '   \n',
      sources: ['notes.md'],
    }, toolContext(projectDir), allow);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('content is required');
    await expect(fs.readdir(path.join(configDir, 'memory'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  describe('English UI (ui.language: en)', () => {
    const HAN = /[\u4e00-\u9fff]/;

    beforeEach(() => {
      mockUiLanguage.value = 'en';
    });

    it('writes an English receipt and stores an English draft title', async () => {
      const handler = await proposeProjectMemoryModule.createHandler();
      const result = await handler.execute({
        topic: 'purpose',
        summary: 'Household expense notes',
        content: 'This folder tracks household expenses in plain notes.',
        sources: ['notes.md'],
      }, toolContext(projectDir), allow);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.output).toBe([
        '"Purpose" draft saved, waiting for your confirmation.',
        'Still waiting for confirmation; confirm it in Settings → Memory to use it',
        'This folder tracks household expenses in plain notes.',
      ].join('\n'));
      expect(result.output).not.toMatch(HAN);

      const drafted = (await listUnifiedMemoryEntries(mockDb.current!)).entries.filter((entry) => entry.id.startsWith('initmem_'));
      expect(drafted).toHaveLength(1);
      expect(drafted[0].title).toBe('Project purpose (init-memory draft)');
      expect(drafted[0].title).not.toMatch(HAN);
    });

    it('writes an English exists receipt for every status without overwriting', async () => {
      const handler = await proposeProjectMemoryModule.createHandler();
      const first = await handler.execute({
        topic: 'key-files',
        summary: 'Notes file',
        content: 'notes.md - household expense notes.',
        sources: ['notes.md'],
      }, toolContext(projectDir), allow);
      expect(first.ok).toBe(true);

      const draftPath = path.join(configDir, 'memory', `initmem-${draftEntryId(projectDir, 'key-files').slice('initmem_'.length)}.md`);
      const statusSentences = {
        candidate: 'Still waiting for confirmation; confirm it in Settings → Memory to use it',
        active: 'Already in use',
        rejected: 'This memory was declined and is not in use',
        stale: 'This memory is out of date and is not in use',
        archived: 'This memory was archived and is not in use',
      } as const;
      for (const status of Object.keys(statusSentences) as Array<keyof typeof statusSentences>) {
        const raw = await fs.readFile(draftPath, 'utf8');
        await fs.writeFile(draftPath, raw.replace(/^status: .+$/m, `status: ${status}`), 'utf8');
        const again = await handler.execute({
          topic: 'key-files',
          summary: 'Notes file',
          content: 'Must not replace the stored note.',
          sources: ['notes.md'],
        }, toolContext(projectDir), allow);
        expect(again.ok).toBe(true);
        if (!again.ok) return;
        expect(again.meta).toMatchObject({ outcome: 'exists', status });
        expect(again.output).toBe([
          '"Key files" draft already exists; not overwritten.',
          statusSentences[status],
          'notes.md - household expense notes.',
        ].join('\n'));
        expect(again.output).not.toMatch(HAN);
      }
    });
  });
});
