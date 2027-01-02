// The helper of a stopped command reads one of these results. "Status: failed" alone made it look for a fault in the script.
// Real shells behind the production Process and task_output tools. Nothing of the runtime is mocked here.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ToolContext, ToolModule } from '../../../../../src/host/protocol/tools';
import { bindBackgroundTaskUiLanguage } from '../../../../../src/host/config/backgroundTaskLocale';
import { processModule } from '../../../../../src/host/tools/modules/shell/process';
import { taskOutputModule } from '../../../../../src/host/tools/modules/shell/taskOutput';
import { timeLimitNote } from '../../../../../src/host/tools/modules/shell/timeLimitNote';
import { getBackgroundTask, killBackgroundTask, startBackgroundTask } from '../../../../../src/host/tools/shell/backgroundTasks';

const REASON = {
  zh: { short: 'Reason: 命令已达到运行时限（不到 1 分钟），已停止。', recorded: '命令已达到运行时限（1.5 分钟），已停止。' },
  en: { short: 'Reason: The command stopped at the time limit (under 1 minute).', recorded: 'The command stopped at the time limit (1.5 minutes).' },
};
let language: 'zh' | 'en' = 'en';
let workspace: string;
let ids: Record<'limit' | 'recorded' | 'ownFailure' | 'userStop' | 'running', string>;

function start(command: string, limitMs: number): string {
  const { taskId, error } = startBackgroundTask(command, workspace, limitMs, { sessionId: 'limit-reason' });
  if (!taskId) throw new Error(error);
  return taskId;
}
async function read(tool: ToolModule, args: Record<string, unknown>): Promise<string> {
  const context = { sessionId: 'limit-reason', workingDir: workspace, abortSignal: new AbortController().signal, emit: () => undefined,
    currentToolCallId: 'call', logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } } as unknown as ToolContext;
  const result = await (await tool.createHandler()).execute(args, context, async () => ({ allow: true }));
  return String(result.ok ? result.output : result.error);
}

const oneCommand: Array<[string, (id: string) => Promise<string>]> = [
  ['Process output', (id) => read(processModule, { action: 'output', task_id: id, block: false })],
  ['Process poll', (id) => read(processModule, { action: 'poll', session_id: id })],
  ['Process log', (id) => read(processModule, { action: 'log', session_id: id })],
  ['task_output', (id) => read(taskOutputModule, { task_id: id, block: false })],
];
const everyCommand: Array<[string, () => Promise<string>, (id: string) => string]> = [
  ['Process list', () => read(processModule, { action: 'list' }), (id) => id.slice(0, 8)],
  ['Process output without an id', () => read(processModule, { action: 'output' }), (id) => id],
  ['task_output without an id', () => read(taskOutputModule, {}), (id) => id],
  ['task_output with an unknown id', () => read(taskOutputModule, { task_id: 'missing' }), (id) => id],
];

describe('the reason a stopped command gives to the helper that watches it', () => {
  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'limit-reason-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    bindBackgroundTaskUiLanguage(() => language);
    ids = {
      limit: start('echo copied; sleep 20', 300),
      // The limit on record is what counts, not how long the command ran.
      recorded: start('sleep 20', 90_000),
      ownFailure: start('echo broken; exit 7', 20_000),
      userStop: start('sleep 20', 20_000),
      running: start('sleep 20', 20_000),
    };
    await killBackgroundTask(ids.recorded, { reason: 'timeout' });
    await killBackgroundTask(ids.userStop, { reason: 'user-stop' });
    await vi.waitFor(() => {
      expect(getBackgroundTask(ids.limit)).toMatchObject({ status: 'failed', timedOut: true });
      expect(getBackgroundTask(ids.ownFailure)?.status).toBe('failed');
    }, { timeout: 10_000 });
  });
  afterAll(async () => {
    await killBackgroundTask(ids.running);
    bindBackgroundTaskUiLanguage(() => 'zh');
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  });

  it('says nothing between the limit and the exit, while the command still runs', () => {
    const record = { timedOut: true, maxRuntime: 90_000 };
    expect(timeLimitNote({ ...record, status: 'running' }, 'en')).toBeUndefined();
    expect(timeLimitNote({ ...record, status: 'failed' }, 'en')).toContain(REASON.en.recorded);
  });

  describe.each(['zh', 'en'] as const)('in %s', (locale) => {
    beforeAll(() => { language = locale; });

    it.each(oneCommand)('%s gives the limit next to the status', async (_, view) => {
      const text = await view(ids.limit);
      expect(text).toContain(`Status: failed\n${REASON[locale].short}`);
      expect(text).toContain('copied');
      expect(await view(ids.recorded)).toContain(REASON[locale].recorded);
    });

    it.each(oneCommand)('%s adds nothing for a failure of its own, a user stop or a running command', async (_, view) => {
      expect(await view(ids.ownFailure)).toMatch(/Status: failed\n(?:Duration: [\d.]+s\nExit code|Exit Code): 7\n/);
      for (const id of [ids.ownFailure, ids.userStop, ids.running]) {
        expect(await view(id)).not.toMatch(/Reason:|运行时限|time limit/);
      }
    });

    it.each(everyCommand)('%s gives the limit only on the commands it stopped', async (_, view, shownId) => {
      const text = await view();
      const entry = (id: string) => {
        const from = text.indexOf(shownId(id));
        expect(from).toBeGreaterThan(-1);
        const next = Object.values(ids).map((other) => text.indexOf(shownId(other))).filter((at) => at > from);
        return text.slice(from, next.length ? Math.min(...next) : undefined);
      };
      expect(entry(ids.limit)).toContain(REASON[locale].short.replace('Reason: ', ''));
      expect(entry(ids.recorded)).toContain(REASON[locale].recorded);
      for (const id of [ids.ownFailure, ids.userStop, ids.running]) expect(entry(id)).not.toMatch(/Reason:|运行时限|time limit/);
    });
  });
});
