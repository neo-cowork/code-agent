// ============================================================================
// 后台命令输出里报告的新文件（N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
// task_output / Process 读回后台命令的输出：输出里报告、命令启动之后写出的文件，
// 与 Bash 前台命令一样挂成产物链里的文件 artifact。还在跑的输出可能半截，不挂。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';
import { collectToolArtifactsFromMetadata } from '../../../../../src/shared/contract/artifactBlob';

const {
  getTaskOutputMock,
  getAllBackgroundTasksMock,
  isTaskIdMock,
  getBackgroundTaskMock,
  killBackgroundTaskMock,
  getAllPtySessionsMock,
  getPtySessionOutputMock,
  getPtySessionLogMock,
  pollPtySessionMock,
  writeToPtySessionMock,
  submitToPtySessionMock,
  killPtySessionMock,
  isPtySessionIdMock,
} = vi.hoisted(() => ({
  getTaskOutputMock: vi.fn(),
  getAllBackgroundTasksMock: vi.fn(),
  isTaskIdMock: vi.fn(),
  getBackgroundTaskMock: vi.fn(),
  killBackgroundTaskMock: vi.fn(),
  getAllPtySessionsMock: vi.fn(),
  getPtySessionOutputMock: vi.fn(),
  getPtySessionLogMock: vi.fn(),
  pollPtySessionMock: vi.fn(),
  writeToPtySessionMock: vi.fn(),
  submitToPtySessionMock: vi.fn(),
  killPtySessionMock: vi.fn(),
  isPtySessionIdMock: vi.fn(),
}));

vi.mock('../../../../../src/host/tools/shell/backgroundTasks', () => ({
  getTaskOutput: (...args: unknown[]) => getTaskOutputMock(...args),
  getAllBackgroundTasks: (...args: unknown[]) => getAllBackgroundTasksMock(...args),
  isTaskId: (...args: unknown[]) => isTaskIdMock(...args),
  getBackgroundTask: (...args: unknown[]) => getBackgroundTaskMock(...args),
  killBackgroundTask: (...args: unknown[]) => killBackgroundTaskMock(...args),
}));

vi.mock('../../../../../src/host/tools/shell/ptyExecutor', () => ({
  getAllPtySessions: (...args: unknown[]) => getAllPtySessionsMock(...args),
  getPtySessionOutput: (...args: unknown[]) => getPtySessionOutputMock(...args),
  getPtySessionLog: (...args: unknown[]) => getPtySessionLogMock(...args),
  pollPtySession: (...args: unknown[]) => pollPtySessionMock(...args),
  writeToPtySession: (...args: unknown[]) => writeToPtySessionMock(...args),
  submitToPtySession: (...args: unknown[]) => submitToPtySessionMock(...args),
  killPtySession: (...args: unknown[]) => killPtySessionMock(...args),
  isPtySessionId: (...args: unknown[]) => isPtySessionIdMock(...args),
}));

import { taskOutputModule } from '../../../../../src/host/tools/modules/shell/taskOutput';
import { processModule } from '../../../../../src/host/tools/modules/shell/process';

const allowAll: CanUseToolFn = async () => ({ allow: true });

function makeCtx(): ToolContext {
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    sessionId: 'reported-files-session',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger,
    emit: () => void 0,
    currentToolCallId: 'tool-call-1',
  } as unknown as ToolContext;
}

function fileArtifacts(meta: Record<string, unknown>) {
  return collectToolArtifactsFromMetadata(meta).filter((artifact) => artifact.path);
}

type Run = (ctx: ToolContext) => Promise<unknown>;

const runTaskOutput: Run = async (ctx) => (await taskOutputModule.createHandler())
  .execute({ task_id: 'task-1' }, ctx, allowAll);
const runProcess = (action: 'output' | 'poll'): Run => async (ctx) => (await processModule.createHandler())
  .execute({ action, task_id: 'task-1', session_id: 'task-1' }, ctx, allowAll);

const READERS: [string, Run][] = [
  ['task_output', runTaskOutput],
  ['Process output', runProcess('output')],
  ['Process poll', runProcess('poll')],
];

let workDir: string;
let xlsx: string;
let taskStartedAt: number;

describe.each(READERS)('%s', (_label, run) => {
  beforeEach(() => {
    vi.clearAllMocks();
    workDir = mkdtempSync(join(tmpdir(), 'neo-background-output-'));
    xlsx = join(workDir, '11月流水.xlsx');
    writeFileSync(xlsx, 'PK fake workbook');
    taskStartedAt = Date.now() - 5_000;
    isTaskIdMock.mockReturnValue(true);
    isPtySessionIdMock.mockReturnValue(false);
    getAllBackgroundTasksMock.mockReturnValue([]);
    getAllPtySessionsMock.mockReturnValue([]);
    getBackgroundTaskMock.mockReturnValue({ taskId: 'task-1', command: 'node make.js', cwd: workDir, startTime: taskStartedAt });
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('attaches a deliverable file artifact for a file the finished command reported writing', async () => {
    getTaskOutputMock.mockResolvedValue({ status: 'completed', output: `saved: ${xlsx} 16 bytes`, exitCode: 0, duration: 1000 });
    const result = await run(makeCtx()) as { ok: boolean; meta?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(fileArtifacts(result.meta ?? {})).toEqual([
      expect.objectContaining({ kind: 'spreadsheet', role: 'deliverable', label: '11月流水.xlsx', path: xlsx }),
    ]);
  });

  it('attaches nothing for a file written before the command started', async () => {
    getTaskOutputMock.mockResolvedValue({ status: 'completed', output: `saved: ${xlsx} 16 bytes`, exitCode: 0, duration: 1000 });
    getBackgroundTaskMock.mockReturnValue({ taskId: 'task-1', command: 'node make.js', cwd: workDir, startTime: Date.now() + 60_000 });
    const result = await run(makeCtx()) as { ok: boolean; meta?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(fileArtifacts(result.meta ?? {})).toEqual([]);
  });

  it('attaches nothing while the command is still running', async () => {
    getTaskOutputMock.mockResolvedValue({ status: 'running', output: `saved: ${xlsx} 16 bytes`, exitCode: null, duration: 1000 });
    const result = await run(makeCtx()) as { ok: boolean; meta?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(fileArtifacts(result.meta ?? {})).toEqual([]);
  });
});
