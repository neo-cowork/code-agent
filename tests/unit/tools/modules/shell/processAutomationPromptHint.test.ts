import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  tasks: new Map<string, {
    taskId: string;
    status: 'running' | 'completed' | 'failed';
    command: string;
    cwd: string;
    startTime: number;
    duration: number;
    exitCode?: number;
    outputFile: string;
  }>(),
  outputs: new Map<string, {
    taskId: string;
    status: 'running' | 'completed' | 'failed';
    output: string;
    exitCode?: number;
    duration: number;
  }>(),
}));

vi.mock('../../../../../src/host/config/backgroundTaskLocale', () => ({
  bindBackgroundTaskUiLanguage: () => {},
  getBackgroundTaskUiLanguage: () => mocks.language,
}));

vi.mock('../../../../../src/host/tools/shell/backgroundTasks', () => ({
  getAllBackgroundTasks: () => Array.from(mocks.tasks.values()),
  getBackgroundTask: (id: string) => mocks.tasks.get(id),
  getTaskOutput: async (id: string) => mocks.outputs.get(id) ?? null,
  killBackgroundTask: async () => ({ success: true }),
  isTaskId: (id: string) => mocks.tasks.has(id),
}));

import { processModule } from '../../../../../src/host/tools/modules/shell/process';
import { taskOutputModule } from '../../../../../src/host/tools/modules/shell/taskOutput';
import { getSystemPromptHint } from '../../../../../src/shared/i18n/sessionTaskSlot';
import type { ToolContext } from '../../../../../src/host/protocol/tools';

function createCtx(): ToolContext {
  return {
    sessionId: 'sess-automation-prompt',
    workingDirectory: '/tmp',
    abortSignal: new AbortController().signal,
    currentToolCallId: 'call-1',
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  } as unknown as ToolContext;
}

const allowAll = async () => ({ allow: true as const });

describe('Process and task_output automation prompt dismiss hint', () => {
  let tempDir: string;

  beforeEach(async () => {
    mocks.language = 'zh';
    mocks.tasks.clear();
    mocks.outputs.clear();
    tempDir = await mkdtemp(path.join(tmpdir(), 'process-automation-hint-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('includes the dismiss hint and automationPromptLikely meta for -1712 failures in Process output, poll, log, and task_output', async () => {
    const logFile = path.join(tempDir, 'timeout-1712.log');
    const logBody = 'execution error: Notes got an error: AppleEvent timed out. (-1712)\n';
    await writeFile(logFile, logBody, 'utf8');

    mocks.tasks.set('task-1712', {
      taskId: 'task-1712',
      status: 'failed',
      command: 'osascript -e \'error "AppleEvent timed out. (-1712)" number -1712\'',
      cwd: tempDir,
      startTime: 1000,
      duration: 120000,
      exitCode: 1,
      outputFile: logFile,
    });
    mocks.outputs.set('task-1712', {
      taskId: 'task-1712',
      status: 'failed',
      output: logBody,
      exitCode: 1,
      duration: 120000,
    });

    const processHandler = await processModule.createHandler();
    const taskOutputHandler = await taskOutputModule.createHandler();

    for (const locale of ['zh', 'en'] as const) {
      mocks.language = locale;
      const expectedHint = getSystemPromptHint(locale);

      const outputRes = await processHandler.execute(
        { action: 'output', task_id: 'task-1712', block: false },
        createCtx(),
        allowAll,
      );
      expect(outputRes.ok).toBe(true);
      if (outputRes.ok) {
        expect(outputRes.output).toContain(expectedHint);
        expect(outputRes.meta?.status).toBe('failed');
        expect(outputRes.meta?.automationPromptLikely).toBe(true);
      }

      const pollRes = await processHandler.execute(
        { action: 'poll', session_id: 'task-1712', block: false },
        createCtx(),
        allowAll,
      );
      expect(pollRes.ok).toBe(true);
      if (pollRes.ok) {
        expect(pollRes.output).toContain(expectedHint);
        expect(pollRes.meta?.automationPromptLikely).toBe(true);
      }

      const logRes = await processHandler.execute(
        { action: 'log', session_id: 'task-1712' },
        createCtx(),
        allowAll,
      );
      expect(logRes.ok).toBe(true);
      if (logRes.ok) {
        expect(logRes.output).toContain(expectedHint);
        expect(logRes.meta?.automationPromptLikely).toBe(true);
      }

      const legacyRes = await taskOutputHandler.execute(
        { task_id: 'task-1712', block: false },
        createCtx(),
        allowAll,
      );
      expect(legacyRes.ok).toBe(true);
      if (legacyRes.ok) {
        expect(legacyRes.output).toContain(expectedHint);
        expect(legacyRes.meta?.automationPromptLikely).toBe(true);
      }
    }
  });

  it('flags the no-exit zero-byte log osascript failure shape without broadening ordinary failures', async () => {
    const zeroLog = path.join(tempDir, 'no-exit.log');
    await writeFile(zeroLog, '', 'utf8');

    mocks.tasks.set('task-no-exit', {
      taskId: 'task-no-exit',
      status: 'failed',
      command: 'osascript -e \'tell application "Notes" to count notes\'',
      cwd: tempDir,
      startTime: 1000,
      duration: 629000,
      exitCode: undefined,
      outputFile: zeroLog,
    });
    mocks.outputs.set('task-no-exit', {
      taskId: 'task-no-exit',
      status: 'failed',
      output: '',
      exitCode: undefined,
      duration: 629000,
    });

    const processHandler = await processModule.createHandler();
    const res = await processHandler.execute(
      { action: 'output', task_id: 'task-no-exit', block: false },
      createCtx(),
      allowAll,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.output).toContain(getSystemPromptHint('zh'));
      expect(res.meta?.automationPromptLikely).toBe(true);
    }
  });

  it('omits the dismiss hint and flag for ordinary AppleScript failures', async () => {
    const plainLog = path.join(tempDir, 'plain-error.log');
    const plainBody = 'execution error: ls: /no/such/folder: No such file or directory (1)\n';
    await writeFile(plainLog, plainBody, 'utf8');

    mocks.tasks.set('task-plain', {
      taskId: 'task-plain',
      status: 'failed',
      command: 'osascript -e \'do shell script "ls /no/such/folder"\'',
      cwd: tempDir,
      startTime: 1000,
      duration: 300,
      exitCode: 1,
      outputFile: plainLog,
    });
    mocks.outputs.set('task-plain', {
      taskId: 'task-plain',
      status: 'failed',
      output: plainBody,
      exitCode: 1,
      duration: 300,
    });

    const processHandler = await processModule.createHandler();
    const taskOutputHandler = await taskOutputModule.createHandler();

    const processRes = await processHandler.execute(
      { action: 'output', task_id: 'task-plain', block: false },
      createCtx(),
      allowAll,
    );
    expect(processRes.ok).toBe(true);
    if (processRes.ok) {
      expect(processRes.output).not.toContain(getSystemPromptHint('zh'));
      expect(processRes.output).not.toContain(getSystemPromptHint('en'));
      expect(processRes.meta?.automationPromptLikely).toBeUndefined();
    }

    const legacyRes = await taskOutputHandler.execute(
      { task_id: 'task-plain', block: false },
      createCtx(),
      allowAll,
    );
    expect(legacyRes.ok).toBe(true);
    if (legacyRes.ok) {
      expect(legacyRes.output).not.toContain(getSystemPromptHint('zh'));
      expect(legacyRes.meta?.automationPromptLikely).toBeUndefined();
    }
  });
});
