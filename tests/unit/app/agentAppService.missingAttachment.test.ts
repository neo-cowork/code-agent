// ============================================================================
// N-FIX-ATTACHMENT-NOT-IN-WORKDIR-FU1：用户提到附件但未上传时，在 sendMessage /
// interruptAndContinue 公开入口追加一行条件 turnSystemContext，并记录日志。
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import { getSessionManager } from '../../../src/host/services';

const loggerSpies = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: () => loggerSpies,
  };
});

vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));
vi.mock('../../../src/host/services', () => ({ getSessionManager: vi.fn() }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: vi.fn(() => ({
    getMessageById: vi.fn(),
    getSessionForkLineage: vi.fn(() => null),
    getSessionForkContextSource: vi.fn(() => null),
    getSessionForkWorkspaceScope: vi.fn(() => null),
  })),
}));
vi.mock('../../../src/host/session/streamSnapshot', () => ({ loadStreamSnapshot: vi.fn() }));
vi.mock('../../../src/host/services/checkpoint', () => ({ getFileCheckpointService: vi.fn() }));
vi.mock('../../../src/host/services/commands/promptCommandService', () => ({
  applyPromptCommandExpansion: vi.fn(async (envelope: unknown) => envelope),
}));

describe('agentAppService missing-attachment turn context', () => {
  let tmpDir: string;
  let taskManager: {
    getOrCreateCurrentOrchestrator: ReturnType<typeof vi.fn>;
    emitAgentEventForSession: ReturnType<typeof vi.fn>;
    startTask: ReturnType<typeof vi.fn>;
    interruptAndContinue: ReturnType<typeof vi.fn>;
    cleanup: ReturnType<typeof vi.fn>;
    setCurrentSessionId: ReturnType<typeof vi.fn>;
    setSessionContext: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-attachment-turn-'));
    taskManager = {
      getOrCreateCurrentOrchestrator: vi.fn(() => ({
        setWorkingDirectory: vi.fn(),
        getWorkingDirectory: vi.fn(() => tmpDir),
      })),
      emitAgentEventForSession: vi.fn(),
      startTask: vi.fn(async () => undefined),
      interruptAndContinue: vi.fn(async () => ({ status: 'steered' })),
      cleanup: vi.fn(),
      setCurrentSessionId: vi.fn(),
      setSessionContext: vi.fn(),
    };
    vi.mocked(getSessionManager).mockReturnValue({
      getMessages: vi.fn(async () => []),
      getSession: vi.fn(async () => ({
        id: 'session-miss-1',
        workingDirectory: tmpDir,
        messages: [],
        messageCount: 0,
        turnCount: 0,
      })),
      getSessionMetadata: vi.fn(() => undefined),
      updateSession: vi.fn(),
    } as never);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function createService(): AgentAppServiceImpl {
    return new AgentAppServiceImpl(
      () => taskManager as never,
      () => null,
      () => 'session-miss-1',
      vi.fn(),
    );
  }

  function baselineTurnContextCount(runOptions: { turnSystemContext?: string[] } | undefined): number {
    return (runOptions?.turnSystemContext ?? []).filter(
      (line) => !line.startsWith('<session_command_center>'),
    ).length;
  }

  it('adds exactly one missing-attachment turnSystemContext line and logs when attachments are empty and user says "分析这张销售表"', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '分析这张销售表',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    const nonBrainLines = (runOptions?.turnSystemContext ?? []).filter(
      (line) => !line.startsWith('<session_command_center>'),
    );
    expect(nonBrainLines).toHaveLength(1);
    expect(nonBrainLines[0]).toContain('本轮未收到任何上传附件');
    expect(nonBrainLines[0]).toContain('~/Downloads');

    expect(loggerSpies.info).toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.objectContaining({
        sessionId: 'session-miss-1',
        keyword: '这张销售表',
        attachments: 0,
        taskFolderEmpty: true,
      }),
    );
  });

  it('adds no missing-attachment line when an attachment is uploaded', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '分析这张销售表',
      attachments: [
        {
          id: 'att-1',
          type: 'file',
          category: 'data',
          name: 'sales.csv',
          size: 12,
          mimeType: 'text/csv',
          data: 'a,b\n1,2',
        },
      ],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
    expect(loggerSpies.info).not.toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.anything(),
    );
  });

  it('adds no missing-attachment line for a plain poem request', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '写一首关于春天的短诗',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
    expect(loggerSpies.info).not.toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.anything(),
    );
  });

  it('adds no missing-attachment line when the prompt contains an explicit existing absolute path', async () => {
    const existingCsv = path.join(tmpDir, 'sales.csv');
    fs.writeFileSync(existingCsv, 'region,amount\neast,100\n', 'utf8');

    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: `分析这张销售表 ${existingCsv}`,
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
    expect(loggerSpies.info).not.toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.anything(),
    );
  });

  it('adds no missing-attachment line when the prompt names an existing file with extension in the working directory', async () => {
    const existingFile = path.join(tmpDir, 'report.xlsx');
    fs.writeFileSync(existingFile, 'dummy', 'utf8');

    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '看看我上传的附件 report.xlsx',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
  });

  it('skips injection when the session already has earlier turns or attachments in history', async () => {
    vi.mocked(getSessionManager).mockReturnValue({
      getMessages: vi.fn(async () => []),
      getSession: vi.fn(async () => ({
        id: 'session-miss-1',
        workingDirectory: tmpDir,
        messages: [
          {
            id: 'msg-1',
            role: 'user',
            content: '这是之前的销售表',
            timestamp: 1,
            attachments: [{ id: 'a1', type: 'file', category: 'data', name: 'sales.csv', size: 10, mimeType: 'text/csv' }],
          },
        ],
        messageCount: 1,
        turnCount: 1,
      })),
      getSessionMetadata: vi.fn(() => undefined),
      updateSession: vi.fn(),
    } as never);

    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '分析这张销售表',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
  });

  it('adds no missing-attachment line for general upload/send discussions ("怎么把文件上传到OSS", "帮我写个上传接口", "写封邮件把报告发给你们老板")', async () => {
    for (const content of [
      '怎么把文件上传到OSS',
      '帮我写个上传接口',
      '写封邮件把报告发给你们老板',
      '这个网站上传图片总失败怎么办',
    ]) {
      taskManager.startTask.mockClear();
      loggerSpies.info.mockClear();

      await createService().sendMessage({
        sessionId: 'session-miss-1',
        content,
        attachments: [],
      });

      const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
      expect(baselineTurnContextCount(runOptions), `unexpected injection for: ${content}`).toBe(0);
      expect(loggerSpies.info).not.toHaveBeenCalledWith(
        'Missing attachment mention detected on turn start',
        expect.anything(),
      );
    }
  });

  it.each([
    '帮我设计这个项目的需求文档',
    '帮我写这份报告，主题是AI趋势',
    '帮我做这个月的销售报表模板',
    '把这个问题整理成表',
    '这个方案怎么样：先做A再做B',
  ])('adds no missing-attachment line for creation/discussion request: %s', async (content) => {
    await createService().sendMessage({ sessionId: 'session-miss-1', content, attachments: [] });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
    expect(loggerSpies.info).not.toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.anything(),
    );
  });

  it.each(['看看这份文件', '看看我上传的附件'])('still adds exactly one line for: %s', async (content) => {
    await createService().sendMessage({ sessionId: 'session-miss-1', content, attachments: [] });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(1);
  });

  it('tells the model to reply in the user\'s own language for an English "Please summarize the attached report"', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: 'Please summarize the attached report',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    const lines = (runOptions?.turnSystemContext ?? []).filter((line) => line.includes('本轮未收到任何上传附件'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('用简明中文');
    expect(lines[0]).toContain('与用户消息相同的语言');
  });

  // --- r5: file-name-based detection ---

  it('adds exactly one missing-attachment line and logs keyword when user says "分析一下 销售数据.xlsx" with no upload and no such file', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '分析一下 销售数据.xlsx',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    const nonBrainLines = (runOptions?.turnSystemContext ?? []).filter(
      (line) => !line.startsWith('<session_command_center>'),
    );
    expect(nonBrainLines).toHaveLength(1);
    expect(nonBrainLines[0]).toContain('本轮未收到任何上传附件');

    expect(loggerSpies.info).toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.objectContaining({
        sessionId: 'session-miss-1',
        keyword: '销售数据.xlsx',
        attachments: 0,
        taskFolderEmpty: true,
      }),
    );
  });

  it('adds no missing-attachment line for "分析一下 销售数据.xlsx" when the file exists in the working directory', async () => {
    const existingFile = path.join(tmpDir, '销售数据.xlsx');
    fs.writeFileSync(existingFile, 'dummy', 'utf8');

    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '分析一下 销售数据.xlsx',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
    expect(loggerSpies.info).not.toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.anything(),
    );
  });

  it.each(['销售数据RR50.xlsx', '会议逐字稿RR50.txt'])(
    'recognizes %s in unspaced prose with adjacent Chinese filenames', async (filename) => {
      fs.writeFileSync(path.join(tmpDir, filename), 'fixture');
      await createService().sendMessage({
        sessionId: 'session-miss-1',
        content: '工作区里有本周的销售数据RR50.xlsx和周会的会议逐字稿RR50.txt，请帮我分析。',
        attachments: [],
      });

      const options = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
      expect(baselineTurnContextCount(options)).toBe(0);
    },
  );

  it('retains full-width punctuation inside an existing filename', async () => {
    fs.writeFileSync(path.join(tmpDir, '报告（终稿）.pdf'), 'fixture');
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '分析附件：报告（终稿）.pdf',
      attachments: [],
    });

    const options = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(options)).toBe(0);
  });

  it('recognizes a path immediately after a full-width colon without checking file existence', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '请分析这份附件：/tmp/sales.csv',
      attachments: [],
    });

    const options = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(options)).toBe(0);
  });

  it('adds no missing-attachment line for creation request "帮我写一个 config.json 的示例"', async () => {
    await createService().sendMessage({
      sessionId: 'session-miss-1',
      content: '帮我写一个 config.json 的示例',
      attachments: [],
    });

    const runOptions = taskManager.startTask.mock.calls[0]?.[3] as { turnSystemContext?: string[] } | undefined;
    expect(baselineTurnContextCount(runOptions)).toBe(0);
    expect(loggerSpies.info).not.toHaveBeenCalledWith(
      'Missing attachment mention detected on turn start',
      expect.anything(),
    );
  });
});
