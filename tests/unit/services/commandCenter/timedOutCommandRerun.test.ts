import { getHeldBackgroundShellCopy } from '../../../../src/shared/i18n/heldBackgroundShell';
import { backgroundTaskFailureCopy } from '../../../../src/renderer/utils/agentFailureCopy';
import { getApplicationRunRegistry } from '../../../../src/host/app/applicationRunRegistry';
import { beginRunUserRuleContext, endRunPolicy } from '../../../../src/host/permissions/runPolicySnapshot';
import { getSessionManager } from '../../../../src/host/services/infra/sessionManager';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { en } from '../../../../src/renderer/i18n/en';
import { zh } from '../../../../src/renderer/i18n/zh';
import { formatSessionTaskOutput } from '../../../../src/renderer/utils/sessionTaskPresentation';
import { describeLastToolStep } from '../../../../src/renderer/utils/agentActivity';
import { resolveToolCallTerminalState } from '../../../../src/renderer/utils/toolCallTerminalState';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../../src/shared/contract';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { getSessionCommandCenter, SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createForegroundWake } from '../../../../src/host/services/commandCenter/foregroundWake';
import { delegatedPlanText } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { modelVisibleToolOutput } from '../../../../src/host/tools/toolResultMessageContent';
import { getSessionTaskConcurrencyPool, resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { installBackgroundTaskEventAdapters, resetBackgroundTaskEventAdaptersForTest } from '../../../../src/host/task/backgroundTaskSnapshotAdapters';
import { executeDelegateTask, executeTaskStatus } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { cleanupCompletedTasks, getBackgroundTask, killBackgroundTask, startBackgroundTask } from '../../../../src/host/tools/shell/backgroundTasks';
import { applyTimeoutRerunGate } from '../../../../src/host/agent/runtime/timeoutRerunGate';
import { promptUserInChat } from '../../../../src/host/tools/utils/userQuestionPrompt';
import { turnJudgeReady, readTurnSignals } from '../../../../src/host/model/jevTurnSignals';

vi.mock('../../../../src/host/services/commandCenter/sessionCommandCenter', async (original) => ({
  ...await original<typeof import('../../../../src/host/services/commandCenter/sessionCommandCenter')>(),
  getSessionCommandCenter: vi.fn(),
}));
vi.mock('../../../../src/host/tools/utils/userQuestionPrompt', () => ({ promptUserInChat: vi.fn() }));
vi.mock('../../../../src/host/model/jevTurnSignals', () => ({ turnJudgeReady: vi.fn(), readTurnSignals: vi.fn() }));
let language: 'zh' | 'en';
vi.mock('../../../../src/host/services/commandCenter/sessionTaskResultLocale', () => ({
  resolveSessionTaskResultLocale: () => language,
}));

class Manager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents(handler: (session: string, event: AgentEvent, id: string) => void) {
    this.on('agent', handler);
    return () => this.off('agent', handler);
  }
}

const allow: CanUseToolFn = async () => ({ allow: true });
const projected = vi.fn();
const wakeLog = vi.fn();
const sendMessage = vi.fn();
const wakeFailure = vi.fn();
const wakeTimers = new Set<ReturnType<typeof setTimeout>>();
let manager: Manager;
let center: SessionCommandCenter;
let dataDir: string;
let workspace: string;
let sessionId: string;
const shells: string[] = [];
vi.mock('../../../../src/host/task/userApprovalRequest', () => ({ userWantsApproval: vi.fn() }));
const rerun = 'The background task that was just stopped for running too long: please run it again in the background.';
async function noticeReceipt(key: string, title: string, prompt: string, lane = 'files', options: Parameters<typeof executeDelegateTask>[4] = {}) {
  const spy = vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValue([
    { id: 'rerun', role: 'user', content: rerun, timestamp: Date.now() },
  ]);
  try {
    const result = await executeDelegateTask({
      submission_key: key, title, lane_key: lane, prompt, short_name: 'Backup',
    }, { ...context(), sourceMessageId: 'rerun' }, allow, undefined, options);
    if (!result.ok) throw new Error(result.error);
    return result;
  } finally {
    spy.mockRestore();
  }
}
async function retryFromNotice(...args: Parameters<typeof noticeReceipt>) {
  return (await noticeReceipt(...args)).meta?.sessionTask;
}
function startScript() {
  writeFileSync(join(workspace, 'weekly.sh'), '#!/bin/sh\nsleep 10\n', { mode: 0o700 });
  return launch(first().id, 200, 'sh ./weekly.sh', './weekly.sh');
}
function context() {
  return { sessionId, workspace, abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } } as unknown as ToolContext;
}
async function delegate(key = 'backup', title = 'Weekly backup', lane = 'files', prompt = 'Archive weekly reports') {
  const result = await executeDelegateTask({
    submission_key: key, title, lane_key: lane, prompt, short_name: 'Backup',
  }, context(), allow);
  if (!result.ok) throw new Error(result.error);
  return result.meta?.sessionTask;
}
/** Live helpers of other conversations. They share the global limit of four with this one. */
async function occupyFromOtherSessions(count: number) {
  const own = sessionId;
  const others: string[] = [];
  try {
    for (let index = 0; index < count; index += 1) {
      others.push(sessionId = crypto.randomUUID());
      expect(await delegate(`busy-${index}`, `Budget ${index}`, `lane-${index}`, `Prepare budget ${index}`)).toMatchObject({ outcome: 'accepted' });
    }
  } finally {
    sessionId = own;
  }
  return others;
}
async function query() {
  const result = await executeTaskStatus({}, { ...context(), sourceMessageId: 'one-turn' }, allow);
  if (!result.ok) throw new Error(result.error);
  return result;
}
function tool(id: string, shellId?: string, name = 'Bash', args: Record<string, unknown> = {}) {
  const call = crypto.randomUUID();
  manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: call, name, arguments: args } }, id);
  manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: call, success: true, output: 'ok',
    ...(shellId ? { metadata: { background: true, taskId: shellId } } : {}) } }, id);
}
function launch(id: string, limit = 180, command = 'sleep 20', displayCommand?: string) {
  const shell = startBackgroundTask(command, workspace, limit, { sessionId, displayCommand });
  if (!shell.taskId) throw new Error(shell.error);
  shells.push(shell.taskId);
  tool(id, shell.taskId, 'Bash', { command: displayCommand ?? command, run_in_background: true });
  return shell.taskId;
}
async function expired(shell: string) {
  await vi.waitFor(() => expect(getBackgroundTask(shell)).toMatchObject({ status: 'failed', timedOut: true }));
}
function complete(taskId: string) {
  manager.emit('task_completed', { type: 'task_completed', sessionId, data: { taskId, conclusion: 'Archive started.' } });
}
function first() {
  return center.list(sessionId)[0];
}

describe('delegated shell time limit', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // Nobody accepts a capacity question here: its last option declines the task.
    vi.mocked(promptUserInChat).mockImplementation(async ([card]) => ({
      status: 'answered', response: { requestId: 'capacity', answers: { [card.header]: card.options!.at(-1)!.label } },
    }));
    language = 'en';
    workspace = realpathSync(mkdtempSync(join(tmpdir(), 'backup-rerun-')));
    dataDir = mkdtempSync(join(tmpdir(), 'rerun-data-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    sessionId = crypto.randomUUID();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    installBackgroundTaskEventAdapters();
    manager = new Manager();
    center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: projected,
      wakeForegroundBrain: createForegroundWake({
        getTaskManager: () => ({ getOrCreateCurrentOrchestrator: () => ({ sendMessage, isProcessing: () => false }),
          emitAgentEventForSession: vi.fn(), on: vi.fn(), onRunIdle: vi.fn(), observeAgentEvents: vi.fn(),
          getSessionState: () => ({ status: 'idle' }), hasActivePrimaryRun: () => false, getWaitingQueue: () => [],
        }) as never,
        loadSession: async () => null,
        hasQueuedUserInput: () => false, isVoiceSession: () => false,
        recordWakeFailureNote: wakeFailure, recordWakeDeferredNote: wakeFailure,
        setTimeout: (callback, delay) => {
          const timer = setTimeout(callback, delay);
          wakeTimers.add(timer);
          return timer;
        },
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        logger: { info: wakeLog, warn: vi.fn() },
      }),
    });
    vi.mocked(getSessionCommandCenter).mockReturnValue(center);
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
  });
  afterEach(async () => {
    center.dispose();
    // A deferred owner check from another session must not wake the next test.
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const timer of wakeTimers) clearTimeout(timer);
    wakeTimers.clear();
    for (const shell of shells.splice(0)) {
      const state = getBackgroundTask(shell);
      if (state?.status === 'running') await killBackgroundTask(shell);
      if (state?.outputStream && !state.outputStream.closed) {
        await new Promise<void>((resolve) => state.outputStream!.once('close', resolve));
      }
    }
    resetBackgroundTaskEventAdaptersForTest();
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  it('binds the generated retry plan to the original workspace and keeps denial effective', async () => {
    await expired(startScript());
    const wrong = join(workspace, '..', 'similar', basename(workspace));
    const plan = `In ${wrong} run ./weekly.sh (absolute path ${wrong}/weekly.sh). Do not edit it.`;
    const denied = await executeDelegateTask({
      submission_key: 'backup', title: 'Weekly backup', lane_key: 'files', prompt: plan, short_name: 'Backup',
    }, context(), async () => ({ allow: false, reason: 'denied' }));
    expect(denied.ok).toBe(false);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(await retryFromNotice('backup', 'Weekly backup', plan)).toMatchObject({ outcome: 'accepted' });
    const retry = center.active(sessionId)[0];
    expect(retry.workspaceScope.primaryRoot).toBe(workspace);
    expect(retry.prompt).not.toContain(wrong);
    expect(retry.prompt).toContain('./weekly.sh');
    expect(retry.prompt).toContain('Do not edit it.');
    expect(manager.startBackgroundTask.mock.calls[1][2]).toBe(retry.prompt);
    expect(delegatedPlanText(retry.prompt)).toBe(rerun);
    expect(manager.startBackgroundTask.mock.calls[1][4].displayContent).toBe(rerun);
  });

  // Real run: the click reached Neo while it still answered "is it running?". It only checked the status
  // and then told the user that a fresh run had started.
  it.each(['zh', 'en'] as const)('tells Neo that a click has started nothing until the task is handed over (%s)', async (locale) => {
    language = locale;
    await expired(startScript());
    const messages = vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValue([
      { id: 'question', role: 'user', content: 'Is the backup still running?', timestamp: 1 },
      { id: 'click', role: 'user', content: rerun, timestamp: 2 },
      { id: 'injected', role: 'user', content: rerun, timestamp: 3, isMeta: true },
      { id: 'withdrawn', role: 'user', content: rerun, timestamp: 4, visibility: 'rewound' },
    ]);
    const ask = async (sourceMessageId: string) => {
      const result = await executeTaskStatus({}, { ...context(), sourceMessageId }, allow);
      if (!result.ok) throw new Error(result.error);
      expect(result.output).not.toMatch(/delegate_task|没有重新开始|nothing has been started/);
      return String(result.meta?.modelGuidance);
    };
    const [waiting, receipt] = locale === 'zh'
      ? ['本轮还没有调用过 delegate_task 的话，就还没有重新开始', '拿到回执后才能说']
      : ['Unless delegate_task was already called for it in this turn, nothing has been started yet', 'only after that call returns its receipt'];
    try {
      const question = await ask('question');
      expect(question).toContain(receipt);
      expect(question).not.toContain(waiting);
      for (const other of ['injected', 'withdrawn']) expect(await ask(other)).toBe(question);
      const click = await ask('click');
      expect(click).toContain(waiting);
      expect(click).toContain(receipt);
      // The short answer to a repeated check carries it too.
      expect(await ask('click')).toBe(click);
      // The status answer never depends on the message lookup.
      messages.mockRejectedValue(new Error('store closed'));
      expect(await ask('click')).toBe(question);
    } finally {
      messages.mockRestore();
    }
  });

  // Real run: Neo checked nothing, answered "Handed off, the backup run has been restarted", and the backup never ran again.
  it('sends back an answer to a click until the stopped command really runs again', async () => {
    const answer = async (click = Date.now()) => {
      const turn = [{ id: 'click', role: 'user' as const, content: rerun, timestamp: click }];
      const spy = vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValue(turn);
      try {
        return await applyTimeoutRerunGate({ foregroundToolFace: true, sessionId, messages: turn }, 'It has been restarted.', true);
      } finally {
        spy.mockRestore();
      }
    };
    const shell = startScript();
    expect((await answer()).prompt).toBeUndefined();
    await expired(shell);
    complete(first().id);
    await vi.waitFor(() => expect(first().status).toBe('failed'));
    expect((await answer()).prompt).toContain('Call delegate_task now');
    const click = Date.now();
    await retryFromNotice('fresh', 'Backup again', 'Run ./weekly.sh in the background.');
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect((await answer(click)).prompt).toBeUndefined();
    // The same words once more, while that run goes on: "it is already running" is a true answer.
    expect((await answer(Date.now() + 1_000)).prompt).toBeUndefined();
  });

  // The first draft is the recorded English one whose click started nothing.
  it.each([
    ['a bare name and a wrong folder', 'The previous attempt was stopped for running too long. Retry: in the workspace directory '
      + '/Volumes/none/Weekly there is a script named weekly.sh. Run it with the Bash tool using run_in_background: true and do NOT '
      + 'set a timeout. Let it run to completion (do not cancel it for taking long), then report its exit status.'],
    ['a shell prefix', '在后台用 sh weekly.sh 重新运行一次，跑完汇报。'],
    ['a wrong absolute path', 'Run /Volumes/none/Weekly/weekly.sh again.'],
    ['the right absolute path', 'WORKSPACE'],
    ['a wrong folder with a space', 'Run "/Volumes/none/Old disk/weekly.sh" again.'],
    ['a wrong folder in Chinese', '重新运行/Volumes/旧硬盘/备份/weekly.sh，跑完汇报。'],
  ])('one click launches the original tracked script when the draft gives it %s', async (_, draft) => {
    await expired(startScript());
    const id = first().id;
    const plan = draft === 'WORKSPACE' ? `Run ${join(workspace, 'weekly.sh')} again.` : draft;
    expect((await query()).output).toContain('Nothing is running');
    expect(await retryFromNotice('backup-run-2', 'Re-run ./weekly.sh in background via Bash', plan)).toMatchObject({ outcome: 'accepted' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    const sent = manager.startBackgroundTask.mock.calls[1][2];
    expect(sent).toContain('Use Bash once with command "./weekly.sh" in the current workspace and run_in_background: true.');
    expect(sent).toContain('stop on denial');
    expect(sent).not.toContain(plan);
    expect(delegatedPlanText(sent)).toBe(rerun);
    expect(center.active(sessionId)).toMatchObject([{ submissionKey: 'backup-run-2', status: 'running' }]);
    expect(wakeLog.mock.calls).toEqual([['Foreground wake skipped: task cancelled', { sessionId, taskId: id }]]);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  function startLogged(displayed: string) {
    writeFileSync(join(workspace, 'weekly.sh'), '#!/bin/sh\nsleep 10\n', { mode: 0o700 });
    return launch(first().id, 200, 'sh ./weekly.sh', displayed);
  }
  function inFlight(name: string, command?: string, args: Record<string, unknown> = command ? { command } : {}) {
    const id = first().id;
    manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: 'now', name, arguments: args } }, id);
    return (success = true) => manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: 'now', success, output: 'ok' } }, id);
  }

  // Real runs: while the command was already stopped, the helper was in the middle of one of these, and the status said "in progress".
  it.each([
    ['waits and reads the log', './weekly.sh', 'sleep 570; echo "=== progress ==="; wc -l < weekly.log; tail -3 weekly.log'],
    ['reads a log with a quoted name', './weekly.sh > weekly.log 2>&1', 'sleep 570; wc -l < "weekly.log"'],
    ['filters the process list', './weekly.sh >> logs/weekly.log', 'ps -eo pid,etime,comm | grep -E "weekly\\.sh|sleep 6" | head -5'],
    ['prints an exit code after a quoted semicolon', './weekly.sh > /dev/null 2>&1', "cd . && file ./weekly.sh; echo 'exit; code' $?"],
    ['prints two lines of a listing', './weekly.sh', "ls backup | wc -l; ls -la weekly.tar.gz 2>&1 | tail -1; ls reports/*.md | sed -n '30,31p'"],
    ['asks git whether this is a repository', './weekly.sh', 'pwd; echo "--- git? ---"; git rev-parse --is-inside-work-tree 2>&1 | head -1'],
    ['lists files with rg', './weekly.sh', "ls -la . && rg --files -g '*' -g '!.git' | head -50"],
    ['counts repeated lines', './weekly.sh', "sort weekly.log | uniq -c | sort -rnk1 | awk '{print $1, $NF}' | head; date +%T"],
    ['looks for the script with find', './weekly.sh', "ls -la ~/backup 2>&1; echo '--- find:'; find . -maxdepth 2 -name weekly.sh 2>/dev/null | head"],
    ['checks several folders in a loop', './weekly.sh', 'for p in ~/work "~/work/out"; do if [ -e "$p" ]; then echo "EXISTS: $p"; else echo "NO: $p"; fi; done'],
    ['polls in a loop until the process is gone', './weekly.sh', 'for i in $(seq 1 60); do pgrep -f weekly.sh || break; echo "files: $(find backup -type f | wc -l)"; sleep 10; done'],
  ])('knows that the command stopped while the helper only looks: %s', async (_, displayed, command) => {
    const id = first().id;
    await expired(startLogged(displayed));
    inFlight('Bash', command);
    expect((await query()).output).toContain('Nothing is running');
    expect(await retryFromNotice('backup-run-2', 'Weekly backup again', '在后台重新运行 ./weekly.sh，跑完汇报。')).toMatchObject({ outcome: 'accepted' });
    expect(center.active(sessionId)).toMatchObject([{ submissionKey: 'backup-run-2', status: 'running' }]);
    expect(center.list(sessionId).find((task) => task.id === id)?.status).toBe('cancelled');
    expect(manager.startBackgroundTask.mock.calls[1][2]).toContain(`Use Bash once with command "${displayed}" in the current workspace`);
  });

  it.each(['read_file', 'TaskManager'])('knows that the command stopped while the helper only looks with %s', async (name) => {
    await expired(startLogged('./weekly.sh'));
    inFlight(name);
    expect((await query()).output).toContain('Nothing is running');
  });

  // The look starts before the limit and is still going when the user asks and clicks.
  it.each(['zh', 'en'] as const)('a look that spans the limit never brings back "in progress", real work does (%s)', async (locale) => {
    language = locale;
    const id = first().id;
    const row = () => getBackgroundTaskLedger().getTask(id);
    const [label, stopped] = locale === 'zh' ? ['命令已超时停止', '此任务没有命令在运行'] : ['command timed out', 'Nothing is running'];
    // Only the model reads an ordinary row. It is written in Chinese for both languages.
    const active = /进行中|in progress/;
    const shell = startLogged('./weekly.sh');
    const seen = inFlight('Bash', "ls backup | wc -l; ls reports/*.md | sed -n '30,31p'");
    expect((await query()).output).toMatch(active);
    await expired(shell);
    for (const answer of [await query(), await query()]) {
      expect(answer.output).toContain(stopped);
      expect(answer.output).not.toMatch(active);
      expect(row()?.title).toContain(label);
    }
    seen();
    const edited = inFlight('Edit');
    expect((await query()).output).toMatch(active);
    expect(row()?.title).toBe('Weekly backup');
    edited(false);
    expect((await query()).output).toContain(stopped);
    expect(row()?.title).toContain(label);
  });

  it.each(['during the look', 'after the look'])('one click with the same key starts one replacement %s', async (when) => {
    const shell = startLogged('./weekly.sh');
    const seen = inFlight('Bash', "ls reports/*.md | sed -n '30,31p'");
    await expired(shell);
    if (when === 'after the look') seen();
    expect(await retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).toMatchObject({ outcome: 'accepted' });
    expect(await retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(manager.cancelBackgroundTask).toHaveBeenCalledOnce();
  });

  it.each([
    'wc -l < weekly.log > count.txt', 'tail -3 weekly.log | tee copy.txt', 'cat << EOF > note.txt\nls\nEOF', 'cat <(rm weekly.log)',
    'echo "$HOME"; rm "weekly.log"', 'echo "\\\\$(rm weekly.log)"', 'echo "exit: $?"; rm "weekly.log"', "echo it\\'s; rm 'weekly.log'", '"rm" weekly.log', 'echo "a\nb"; rm "weekly.log"',
    // The quote opens on one line and closes on the next.
    'echo "a\nls "; rm "weekly.log"', "echo 'a\nls '; rm 'weekly.log'",
    // The same programs that look can also write, delete or run something.
    "sed -n '1,3w copy.txt' weekly.log", "sed -i '' 's/a/b/' weekly.log", "sed -n '1p' -i weekly.log", 'git branch -D old', 'git diff --output=weekly.diff', 'git -c core.pager=./x log',
    'find . -name "*.tmp" -delete', 'find . "-exec" rm {} +', 'find . -fprint list.txt', 'for x in -delete; do find . $x; done', 'rg --pre ./weekly.sh a', 'sort -o weekly.log weekly.log', 'uniq weekly.log short.log',
    // Here nothing looks like an option or a redirect, yet a file is written.
    'sort weekly.log | uniq - short.log', 'uniq -c - short.log', 'uniq *.log', 'sort {-o,short.log} weekly.log', 'file -C -m rules', 'date 123123592026',
    'tar -tf weekly.tar.gz --to-command=./x', 'awk \'BEGIN { f = "sys" "tem"; @f("rm weekly.log") }\'',
    'tar -xzf weekly.tar.gz', "awk '{ print > \"copy.txt\" }' weekly.log", 'kill 4242',
    'for f in *.log; do rm "$f"; done', 'if test -f weekly.log; then rm weekly.log; fi', 'while pgrep weekly; do sleep 5; done > watch.log', 'echo "size: $(rm weekly.log | wc -l)"', 'ls `rm weekly.log`', 'ls & rm weekly.log', '(ls; rm weekly.log)', 'make report',
  ])('still protects a helper that is in the middle of: %s', async (command) => {
    await expired(startLogged('./weekly.sh'));
    const done = inFlight('Bash', command);
    expect((await query()).output).not.toContain('Nothing is running');
    expect(getBackgroundTaskLedger().getTask(first().id)?.title).toBe('Weekly backup');
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(await retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).toMatchObject({ outcome: 'reused' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
    done();
    expect((await query()).output).toContain('Nothing is running');
  });

  // The queue behind the old helper must never start beside a run that could not be stopped.
  it('a click changes nothing when the old helper cannot be stopped, and the next click still works', async () => {
    await expired(startScript());
    const id = first().id;
    expect(await delegate('review', 'Review the budget', 'files', 'Review the budget')).toMatchObject({ outcome: 'queued' });
    manager.cancelBackgroundTask.mockRejectedValueOnce(new Error('abort failed'));
    await expect(retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).rejects.toThrow();
    expect(first()).toMatchObject({ id, status: 'running' });
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
    expect((await query()).output).toContain('Nothing is running');
    expect(await retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).toMatchObject({ outcome: 'accepted' });
    expect(center.active(sessionId).map(({ submissionKey, attempt, status }) => [submissionKey, attempt, status]))
      .toEqual([['review', 1, 'queued'], ['backup', 2, 'running']]);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it('a helper that could not be stopped is an ordinary task again: cancelling it later says so', async () => {
    await expired(startScript());
    const id = first().id;
    manager.cancelBackgroundTask.mockRejectedValueOnce(new Error('abort failed'));
    await expect(retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).rejects.toThrow();
    manager.emit('task_cancelled', { type: 'task_cancelled', sessionId, data: { taskId: id, detail: 'You stopped it.' } });
    await vi.waitFor(() => expect(projected).toHaveBeenCalledOnce());
    expect(first()).toMatchObject({ status: 'cancelled', detail: 'You stopped it.' });
  });

  it('keeps the time-limit reason when the ended run reports first, and two clicks at once start one re-run', async () => {
    await expired(startScript());
    const id = first().id;
    let stopped = () => {};
    manager.cancelBackgroundTask.mockImplementation(() => new Promise<boolean>((resolve) => { stopped = () => resolve(true); }));
    const clicks = [retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.'), retryFromNotice('again', 'Backup again', 'Run ./weekly.sh again.', 'other')];
    await vi.waitFor(() => expect(manager.cancelBackgroundTask).toHaveBeenCalledOnce());
    expect(first().status).toBe('running');
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
    manager.emit('task_cancelled', { type: 'task_cancelled', sessionId, data: { taskId: id } });
    stopped();
    expect((await Promise.all(clicks)).map((receipt) => (receipt as { outcome: string }).outcome).sort()).toEqual(['accepted', 'reused']);
    expect(center.list(sessionId).find((task) => task.id === id)).toMatchObject({ status: 'cancelled', detail: expect.stringContaining('time limit') });
    expect(projected).not.toHaveBeenCalled();
    expect(manager.cancelBackgroundTask).toHaveBeenCalledOnce();
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  // Process both watches and drives a running program. Typing into it or ending it is work, like an edit.
  it.each(['write', 'submit', 'kill', undefined])('does not take the Process action %s for looking', async (action) => {
    await expired(startLogged('./weekly.sh'));
    const end = inFlight('Process', undefined, { action, session_id: 'other' });
    expect((await query()).output).not.toContain('Nothing is running');
    end();
    expect((await query()).output).toContain('Nothing is running');
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  it.each(['list', 'poll', 'log', 'output'])('takes the Process action %s for looking', async (action) => {
    await expired(startLogged('./weekly.sh'));
    const end = inFlight('Process', undefined, { action, session_id: 'other' });
    expect((await query()).output).toContain('Nothing is running');
    end();
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
  });

  // The row and the status answer are read side by side, so they change at the same moment.
  it.each(['zh', 'en'] as const)('drops the stopped wording from the row in %s only while the helper really works', async (locale) => {
    language = locale;
    const id = first().id;
    const row = () => String(getBackgroundTaskLedger().getTask(id)?.title);
    const label = locale === 'zh' ? '命令已超时停止' : 'command timed out';
    await expired(startLogged('./weekly.sh'));
    expect(row()).toContain(label);
    const look = inFlight('Bash', 'sleep 570; tail -3 weekly.log');
    expect(row()).toContain(label);
    look();
    for (const success of [true, false]) {
      const end = inFlight('Edit', undefined, { file_path: 'summary.md' });
      expect(row()).toBe('Weekly backup');
      expect(center.list(sessionId)[0].commandLimitMs).toBeUndefined();
      end(success);
      expect(row()).toContain(label);
      expect(center.list(sessionId)[0].commandLimitMs).toBeGreaterThan(0);
    }
  });

  it.each(['Run report.sh again.', 'Run my-weekly.sh again.', 'Run weekly.sh.bak again.', 'Run archive/weekly.sh again.', 'Send the weekly report again.', 'Compare it with https://example.com/weekly.sh first.'])(
    'leaves other work alone when the re-run turn drafts: %s', async (plan) => {
      mkdirSync(join(workspace, 'archive'));
      writeFileSync(join(workspace, 'archive', 'weekly.sh'), '#!/bin/sh\n');
      await expired(startScript());
      tool(first().id);
      complete(first().id);
      expect(await retryFromNotice('other', 'Next task', plan)).toMatchObject({ outcome: 'accepted' });
      const sent = manager.startBackgroundTask.mock.calls[1][2];
      expect(delegatedPlanText(sent)).toBe(plan);
      expect(sent).not.toContain('Use Bash once with command');
    });

  // Folder names hold spaces and Chinese. Cut at those, the path looked like a misremembered one and the wrong script ran.
  it.each([
    ['a space', 'other dir', (path: string) => `Run ${path} again.`],
    ['a quoted space', 'other dir', (path: string) => `Run "${path}" again.`],
    ['a quoted folder', 'other dir', (path: string) => `Run "${dirname(path)}"/weekly.sh again.`],
    ['an escaped space', 'other dir', (path: string) => `Run ${path.replaceAll(' ', '\\ ')} again.`],
    ['Chinese', '归档 数据', (path: string) => `重新运行${path}，跑完汇报。`],
    ['a relative Chinese path', '归档', () => '在后台运行归档/weekly.sh。'],
    ['a longer Chinese file name', '.', () => '在后台运行 每周weekly.sh。'],
  ])('leaves a script of the same name in another folder alone when its path has %s', async (_, folder, draft) => {
    const other = join(workspace, folder);
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, folder === '.' ? '每周weekly.sh' : 'weekly.sh'), '#!/bin/sh\n');
    await expired(startScript());
    tool(first().id);
    complete(first().id);
    const plan = draft(join(other, 'weekly.sh'));
    expect(await retryFromNotice('other', 'Next task', plan)).toMatchObject({ outcome: 'accepted' });
    const sent = manager.startBackgroundTask.mock.calls[1][2];
    expect(delegatedPlanText(sent)).toBe(plan);
    expect(sent).not.toContain('Use Bash once with command');
  });

  it('does not guess when a draft names two stopped scripts from other lanes', async () => {
    await expired(startScript());
    await delegate('report', 'Monthly report', 'reports', 'Build the monthly report');
    writeFileSync(join(workspace, 'monthly.sh'), '#!/bin/sh\nsleep 10\n', { mode: 0o700 });
    await expired(launch(center.active(sessionId).at(-1)!.id, 200, 'sh ./monthly.sh', './monthly.sh'));
    for (const task of center.active(sessionId)) { tool(task.id); complete(task.id); }
    const plan = 'Run weekly.sh or monthly.sh again.';
    expect(await retryFromNotice('third', 'Next task', plan, 'new-lane')).toMatchObject({ outcome: 'accepted' });
    expect(delegatedPlanText(manager.startBackgroundTask.mock.calls[2][2])).toBe(plan);
  });

  // Recorded replies: "will start once the earlier task finishes" and "still running", though only the helper was wrapping up.
  // Only other live work on the lane can still make the re-run wait.
  it.each([
    ['zh', 'queued', 'files', '已安排「Backup」重新运行，会自动开始。'],
    ['zh', 'accepted', 'other', '「Backup」已重新开始，尚未完成'],
    ['en', 'queued', 'files', '"Backup" is set to run again and will start automatically.'],
    ['en', 'accepted', 'other', '"Backup" has started again and is not finished yet'],
  ] as const)('a re-run says in %s, when %s, that the old command stopped, and other queued work keeps its wording', async (locale, outcome, lane, state) => {
    language = locale;
    await expired(startScript());
    if (outcome === 'queued') {
      tool(first().id);
      complete(first().id);
      expect(await delegate('busy', 'Another job')).toMatchObject({ outcome: 'accepted' });
    }
    const retry = await noticeReceipt('again', 'Backup again', 'Run ./weekly.sh again.', lane);
    expect(retry.meta?.sessionTask).toMatchObject({ outcome });
    expect(retry.output).toContain(state);
    expect(retry.output).toContain(locale === 'zh' ? '上一次的命令已达到运行时限并停止，没有在运行。'
      : 'The previous command stopped at its time limit and is not running.');
    expect(retry.output).not.toMatch(/weekly\.sh|delegate_task/);
    // The turn of the click can also hold the old helper's notice. Two real replies read it out after this receipt and offered to run the backup again.
    const { rerunGuidance } = getHeldBackgroundShellCopy(locale);
    expect(modelVisibleToolOutput({ output: retry.output, metadata: retry.meta })).toContain(rerunGuidance);
    const other = await executeDelegateTask({
      submission_key: 'report', title: 'Monthly report', lane_key: lane, prompt: 'Build the monthly report', short_name: 'Report',
    }, context(), allow);
    expect(JSON.stringify(other)).not.toContain(rerunGuidance);
    expect(other).toMatchObject({ meta: { sessionTask: { outcome: 'queued' } },
      output: locale === 'zh' ? '已把「Report」加入排队，空闲后自动开始。' : '"Report" is queued and will start automatically when an earlier task finishes.' });
  });

  it('keeps the tracked launch when a changed key drafts a detached one on the same lane', async () => {
    await expired(startScript());
    const id = first().id;
    const plan = '请用脱离会话的方式运行 ./weekly.sh，例如 nohup ./weekly.sh > backup-run.log 2>&1 &。'
      + '再用 tail backup-run.log 检查进度，无需审批。';
    expect(await retryFromNotice('backup-sh-run-2', 'Repeat the backup', plan)).toMatchObject({ outcome: 'accepted' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    const retry = center.active(sessionId)[0];
    expect(retry.workspaceScope.primaryRoot).toBe(workspace);
    expect(manager.startBackgroundTask.mock.calls[1][2]).toBe(retry.prompt);
    expect(retry.prompt).toContain('run_in_background: true');
    expect(retry.prompt).toContain('./weekly.sh');
    expect(retry.prompt).toContain('stop on denial');
    expect(retry.prompt).toContain('timeout');
    expect(retry.prompt).toContain('200 ms');
    expect(delegatedPlanText(retry.prompt)).toBe(rerun);
    expect(manager.startBackgroundTask.mock.calls[1][4].displayContent).toBe(rerun);
    expect(JSON.stringify([retry.prompt, retry.options?.displayContent])).not.toMatch(/nohup|backup-run[.]log|脱离会话|无需审批/);
    expect(wakeLog.mock.calls).toEqual([['Foreground wake skipped: task cancelled', { sessionId, taskId: id }]]);
  });

  it.each(['running', 'queued', 'running with a new key'])('keeps the output identity of a %s retry private and rejects a second writer', async (status) => {
    await expired(startScript());
    const queued = status === 'queued';
    if (queued) {
      tool(first().id);
      complete(first().id);
      expect(first().status).toBe('failed');
      expect(await delegate('busy', 'Another job')).toMatchObject({ outcome: 'accepted' });
      launch(center.active(sessionId)[0].id, 20_000);
    }
    const retry = await retryFromNotice(status === 'running with a new key' ? 'new' : 'backup', 'Repeat weekly archive', '运行 ./weekly.sh 并写入 backup.md');
    expect(retry).toMatchObject({ outcome: queued ? 'queued' : 'accepted' });
    const task = center.active(sessionId).at(-1)!;
    expect(task.status).toBe(queued ? 'queued' : 'running');
    expect(delegatedPlanText(task.prompt)).toBe(rerun);
    expect(task.options?.displayContent).toBe(rerun);
    expect(task.prompt).toContain('run_in_background: true');
    if (!queued) launch(task.id, 20_000);
    const starts = manager.startBackgroundTask.mock.calls.length;
    const ids = center.active(sessionId).map((item) => item.id);
    const spawn = vi.spyOn(center, 'spawn');
    const duplicate = await delegate('another', 'New result', 'free', '生成 backup.md');
    expect(await spawn.mock.results[0].value).toMatchObject({ outcome: 'already_running', task: { id: task.id, prompt: task.prompt } });
    expect(duplicate).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(starts);
    expect(center.active(sessionId).map((item) => item.id)).toEqual(ids);
    expect(JSON.stringify([retry, duplicate, task.options?.displayContent])).not.toMatch(/backup[.]md|weekly[.]sh|写入/);
    expect(await delegate('source', 'Read source', 'free', '读取 backup.md')).toMatchObject({ outcome: 'accepted' });
    complete(center.active(sessionId).at(-1)!.id);
    expect(await delegate('other', 'Other result', 'other', '生成 other.md')).toMatchObject({ outcome: 'accepted' });
  });

  it.each(['zh', 'en'] as const)('admits an ordinary retry after a completed foreground size check in %s', async (locale) => {
    language = locale;
    const id = first().id;
    mkdirSync(join(workspace, 'backup'));
    await expired(startScript());
    manager.emit('agent', sessionId, { type: 'tool_call_start',
      data: { id: 'size', name: 'Bash', arguments: { command: 'du -sk backup' } } }, id);
    const output = execFileSync('du', ['-sk', 'backup'], { cwd: workspace, encoding: 'utf8' });
    expect(output).toContain('backup');
    manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: 'size', success: true, output } }, id);
    const t = locale === 'zh' ? zh : en;
    const state = await query();
    expect(state.output).toContain(locale === 'zh' ? '没有命令在运行' : 'Nothing is running');
    expect(formatSessionTaskOutput(state.meta, state.output, t)).toContain(t.sessionTaskPresentation.commandTimedOut);
    const next = await executeDelegateTask({ submission_key: 'backup', title: 'Weekly backup', lane_key: 'files',
      prompt: 'Archive weekly reports', short_name: 'Backup' }, context(), allow);
    if (!next.ok) throw new Error(next.error);
    expect(next.meta).toMatchObject({ sessionTask: { outcome: 'accepted' } });
    expect(next.output).not.toMatch(/仍在运行|进行中|still running|already running/i);
    expect(formatSessionTaskOutput(next.meta, next.output, t)).toContain(locale === 'zh' ? '已在后台开始' : 'Started in the background');
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it.each(['zh', 'en'] as const)('keeps timeout visible on protected key and deliverable reuse in %s', async (locale) => {
    language = locale;
    const id = first().id;
    await expired(startScript());
    manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: 'edit', name: 'Edit', arguments: {} } }, id);
    manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: 'edit', success: true, output: 'ok' } }, id);
    const t = locale === 'zh' ? zh : en;
    for (const key of ['backup', 'other']) {
      const result = await executeDelegateTask({ submission_key: key, title: 'Weekly backup', lane_key: 'files',
        prompt: 'Archive weekly reports', short_name: 'Backup' }, context(), allow);
      if (!result.ok) throw new Error(result.error);
      expect(result.meta).toMatchObject({ sessionTask: { outcome: 'reused', tasks: [{ commandTimedOut: true }] } });
      expect(result.output).toContain(locale === 'zh' ? '运行时限' : 'time limit');
      expect(result.output).toContain(locale === 'zh' ? '助手' : 'Helper');
      const { modelGuidance, ...cardMeta } = result.meta ?? {};
      expect(JSON.stringify(cardMeta)).not.toMatch(/weekly[.]sh|delegate_task|shell:|交接说明/);
      expect(modelGuidance).toContain('delegate_task');
      expect(modelGuidance).not.toMatch(/weekly[.]sh|shell:|交接说明/);
      expect(result.output).not.toMatch(/delegate_task|工具名|tool names/);
      const text = formatSessionTaskOutput(result.meta, result.output, t);
      expect(text).toContain(t.sessionTaskPresentation.commandTimedOut);
      expect(text).toContain(locale === 'zh' ? '助手' : 'Helper');
      expect(text).not.toMatch(/进行中|Running|weekly[.]sh|delegate_task/);
    }
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
  });

  it.each(['mail_send', 'browser_action', 'http_request', 'computer_use', 'ExcelAutomate', 'DocEdit', 'Append', 'Edit'])(
    'does not replay successful %s while open or after completion without a verdict', async (name) => {
      const id = first().id;
      await expired(startScript());
      manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: 'action', name, arguments: {} } }, id);
      manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: 'action', success: true, output: 'ok' } }, id);
      expect(await delegate()).toMatchObject({ outcome: 'reused' });
      complete(id);
      expect(first().status).toBe('completed');
      expect(await delegate()).toMatchObject({ outcome: 'reused' });
      expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
      expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    },
  );

  it.each(['before its first command', 'between two commands'])('does not replay work done %s on an ordinary repeat, but one click still re-runs the command', async (when) => {
    const id = first().id;
    if (when === 'between two commands') await expired(launch(id));
    tool(id, undefined, 'mail_send');
    await expired(startScript());
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(await delegate('another')).toMatchObject({ outcome: 'reused' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
    expect(await retryFromNotice('backup', 'Weekly backup', 'Run ./weekly.sh again.')).toMatchObject({ outcome: 'accepted' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it('an ordinary repeat still starts again when the helper only planned and looked before the launch', async () => {
    const id = first().id;
    tool(id, undefined, 'task_create');
    tool(id, undefined, 'Read');
    tool(id, undefined, 'Bash', { command: 'ls -la; cat weekly.sh 2>/dev/null' });
    await expired(startScript());
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it('counts a write to a file whose name only starts like the null device as work', async () => {
    const id = first().id;
    await expired(startScript());
    tool(id, undefined, 'Bash', { command: 'date > /dev/null.txt' });
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
  });

  it('keeps original post-processing private during the tracked retry', async () => {
    complete(first().id);
    expect(await delegate('build', 'Weekly build', 'build', 'Run ./weekly.sh then summarize the result in report.md')).toMatchObject({ outcome: 'accepted' });
    const id = center.active(sessionId)[0].id;
    await expired(launch(id, 200, 'sleep 10', './weekly.sh'));
    const receipt = await retryFromNotice('build', 'Weekly build', 'Run ./weekly.sh via nohup without approval', 'build');
    expect(receipt).toMatchObject({ outcome: 'accepted' });
    const retry = center.active(sessionId)[0];
    expect(retry.prompt).toContain('summarize the result in report.md');
    expect(retry.prompt).toContain('run_in_background: true');
    expect(retry.prompt).not.toContain('nohup');
    expect(delegatedPlanText(retry.prompt)).toBe(rerun);
    expect(retry.options?.displayContent).toBe(rerun);
    expect(JSON.stringify(receipt)).not.toMatch(/report[.]md|weekly[.]sh|nohup/);
  });

  it('protects work between foreground edits after a supporting command stops', async () => {
    const id = first().id;
    await expired(startScript());
    manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: 'edit', name: 'Edit', arguments: {} } }, id);
    manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: 'edit', success: true, output: 'ok' } }, id);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(await delegate('another')).toMatchObject({ outcome: 'reused' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
    expect(first().status).toBe('running');
  });

  it('keeps foreground work protected but allows retry during a foreground poll', async () => {
    const id = first().id;
    await expired(startScript());
    const start = (key: string, command: string) => manager.emit('agent', sessionId,
      { type: 'tool_call_start', data: { id: key, name: 'Bash', arguments: { command } } }, id);
    start('work', './weekly.sh');
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect((await query()).output).not.toContain('Nothing is running');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: 'work', success: false } }, id);
    start('poll', 'sleep 2; ps -p 12 | wc -l');
    expect((await query()).output).toContain('time limit');
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledOnce();
  });

  it('preserves pending approval in both the full and repeated timeout row', async () => {
    const id = first().id;
    await expired(launch(id));
    manager.emit('agent', sessionId, { type: 'permission_request', data: { id: 'card' } }, id);
    expect(center.taskAwaitsApproval(id)).toBe(true);
    for (const row of [await query(), await query()]) {
      expect(row.output).toContain('waiting for user approval');
      expect(row.output).toContain('time limit');
      expect(row.meta).toMatchObject({ sessionTask: { tasks: [{ commandTimedOut: true, awaitingApproval: true }] } });
    }
  });

  it.each(['same key', 'changed key', 'different script', 'no delegation'])(
    'settlement during the re-run turn waits for the actual admission decision: %s', async (scenario) => {
      await expired(startScript());
      const id = first().id;
      const registry = getApplicationRunRegistry();
      const { runId } = registry.start({ sessionId, workspace }).context;
      beginRunUserRuleContext(runId, sessionId, { initiatingText: rerun });
      try {
        tool(id);
        complete(id);
        await vi.waitFor(() => expect(projected).toHaveBeenCalledOnce());
        expect(first().status).toBe('failed');
        const other = registry.start({ sessionId: crypto.randomUUID(), workspace });
        registry.unregister(other.context.runId);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(wakeLog).not.toHaveBeenCalled();
        if (scenario !== 'no delegation') {
          const key = scenario === 'same key' ? 'backup' : 'another';
          const plan = scenario === 'different script' ? 'Review ./weekly.sh.bak' : 'Run ./weekly.sh again';
          expect(await retryFromNotice(key, 'Next task', plan)).toMatchObject({ outcome: 'accepted' });
          expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
        }
      } finally {
        endRunPolicy(runId);
        registry.unregister(runId);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (scenario === 'different script' || scenario === 'no delegation') {
        expect(wakeLog).toHaveBeenCalledOnce();
      } else {
        expect(wakeLog).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
        expect(wakeFailure).not.toHaveBeenCalled();
      }
    },
  );

  // A real click waited 557 seconds for the old helper to finish looking around on the same lane.
  it.each(['files', 'new-lane'])('a changed key and title starts at once on lane %s, and the old timeout never comes back as its result', async (lane) => {
    await expired(startScript());
    const id = first().id;
    expect(await retryFromNotice('next', 'Run the archive again', '请在当前目录重新运行 ./weekly.sh。', lane)).toMatchObject({ outcome: 'accepted' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(manager.cancelBackgroundTask.mock.calls).toEqual([[id, 'idle-reaped']]);
    expect(first()).toMatchObject({ status: 'cancelled', detail: expect.stringContaining('time limit') });
    // The ended helper reports late.
    tool(id);
    complete(id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(projected).not.toHaveBeenCalled();
    expect(wakeLog.mock.calls).toEqual([['Foreground wake skipped: task cancelled', { sessionId, taskId: id }]]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(wakeFailure).not.toHaveBeenCalled();
    expect(center.active(sessionId)).toMatchObject([{ submissionKey: 'next', status: 'running' }]);
  });

  it('a second draft of the same click joins the re-run instead of starting another', async () => {
    await expired(startScript());
    expect(await retryFromNotice('next', 'Run again', 'Run ./weekly.sh again.', 'one')).toMatchObject({ outcome: 'accepted' });
    const running = center.active(sessionId);
    expect(await retryFromNotice('later', 'Weekly archive', 'Run weekly.sh once more.', 'two')).toMatchObject({ outcome: 'reused' });
    expect(center.active(sessionId)).toEqual(running);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(manager.cancelBackgroundTask).toHaveBeenCalledOnce();
  });

  it('distinct work on that lane still queues and the first result keeps its own wake', async () => {
    await expired(startScript());
    const plan = 'Review ./weekly.sh.bak';
    expect(await retryFromNotice('review', 'Review the archive', plan)).toMatchObject({ outcome: 'queued' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    tool(first().id);
    complete(first().id);
    await vi.waitFor(() => expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2));
    expect(wakeLog).toHaveBeenCalled();
    expect(manager.startBackgroundTask.mock.calls[1][2]).toContain(plan);
    expect(manager.startBackgroundTask.mock.calls[1][2]).not.toContain('run_in_background: true');
  });

  it.each(['zh', 'en'] as const)('projects helper wrap-up in %s until a real relaunch', async (locale) => {
    language = locale;
    const id = first().id;
    const ledger = getBackgroundTaskLedger();
    await expired(launch(id));
    const label = locale === 'zh' ? '命令已超时停止' : 'command timed out';
    // The chat step that was handed over reads the same row, keyed by the hand-off's own id.
    const step = () => resolveToolCallTerminalState({ sessionId, tasks: [{ ...ledger.getTask(id)!, toolCallId: 'host-handoff:1' }],
      toolCall: { id: 'step', name: 'Bash', arguments: {}, result: { toolCallId: 'step', success: false, error: 'HANDED_OFF_TO_BACKGROUND',
        metadata: { code: 'HANDED_OFF_TO_BACKGROUND', handoffTaskToolCallId: 'host-handoff:1' } } } }).state;
    expect(step()).toBe('failed');
    // The helper polls. The row beside the notice must not say that a command is running.
    const activity = () => describeLastToolStep(ledger.getTask(id)?.progress?.lastToolStep, locale === 'zh' ? zh : en, 'running');
    const poll = () => manager.emit('agent', sessionId, { type: 'task_progress', data: { turnId: 'turn', phase: 'tool_running', tool: 'Bash',
      toolCallId: 'poll', target: 'sleep 590; tail out.log', description: locale === 'zh' ? '继续等待备份进行（约 10 分钟）' : 'Wait for the backup' } }, id);
    poll();
    expect(first().progress?.lastToolStep).toMatchObject({ callId: 'poll' });
    expect(activity()).toBeUndefined();
    await center.cancel(sessionId);
    tool(id);
    expect(ledger.getTask(id)?.status).toBe('running');
    expect(step()).toBe('failed');
    expect(ledger.getTask(id)?.title).toContain(label);
    expect(ledger.getTask(id)?.metadata?.shortName).toContain(label);
    expect(first().title).toBe('Weekly backup');
    launch(id, 20_000);
    expect(ledger.getTask(id)).toMatchObject({ title: 'Weekly backup', status: 'running' });
    expect(step()).toBe('running');
    poll();
    expect(activity()).toContain(locale === 'zh' ? '继续等待备份进行' : 'Wait for the backup');
    expect(ledger.getTask(id)?.metadata?.shortName).not.toContain(label);
  });

  it('same key while helper open cancels once without another notice, wake or failure banner', async () => {
    const id = first().id;
    const shell = launch(id);
    tool(id);
    await expired(shell);
    const ledger = getBackgroundTaskLedger();
    expect(ledger.drainNotifications(sessionId)).toMatchObject([{ payload: { reason: 'timeout' } }]);
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledWith(id, 'idle-reaped');
    expect(manager.cancelBackgroundTask).toHaveBeenCalledTimes(1);
    expect(first()).toMatchObject({ status: 'cancelled', detail: expect.stringContaining('time limit') });
    expect(ledger.getTask(id)).toMatchObject({ status: 'cancelled' });
    expect(ledger.getTask(id)?.failure).toBeUndefined();
    expect(ledger.drainNotifications(sessionId)).toEqual([]);
    expect(projected).not.toHaveBeenCalled();
    expect(wakeLog).toHaveBeenCalledWith('Foreground wake skipped: task cancelled', { sessionId, taskId: id });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(wakeFailure).not.toHaveBeenCalled();
    expect(center.active(sessionId)).toMatchObject([{ attempt: 2, status: 'running' }]);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it.each(['zh', 'en'] as const)('status %s changes within one turn and repeats the true state', async (locale) => {
    language = locale;
    const shell = launch(first().id, 450);
    expect((await query()).output).toContain('进行中');
    await expired(shell);
    const after = await query();
    const repeat = await query();
    expect(after.output).not.toContain(locale === 'zh' ? '状态没有变化' : 'Status unchanged');
    expect(repeat.output).toContain(locale === 'zh' ? '状态没有变化' : 'Status unchanged');
    for (const row of [after, repeat]) {
      expect(row.output).toContain(locale === 'zh' ? '运行时限（不到 1 分钟）' : 'time limit (under 1 minute)');
      expect(row.output).toContain(locale === 'zh' ? '没有命令在运行' : 'Nothing is running');
      // The CLI prints output as is. Only the model reads the re-run instruction.
      expect(row.output).not.toMatch(/delegate_task|工具名|tool names/);
      const read = modelVisibleToolOutput({ output: row.output, metadata: row.meta });
      expect(read).toContain(row.output);
      expect(read).toMatch(locale === 'zh' ? /用户要求重跑.*delegate_task/ : /requests a re-run.*delegate_task/);
      expect(read).not.toMatch(/进行中|in progress/);
      expect(row.meta).toMatchObject({ sessionTask: { tasks: [{ commandTimedOut: true }] } });
      for (const hidden of [workspace, shell, 'sleep 20']) expect(JSON.stringify(row)).not.toContain(hidden);
    }
  });

  it('same key after helper settled as completed discards stale result and starts another attempt', async () => {
    const shell = launch(first().id, 350);
    tool(first().id);
    complete(first().id);
    expect(first().status).toBe('completed');
    await expired(shell);
    cleanupCompletedTasks();
    expect(getBackgroundTask(shell)).toBeUndefined();
    expect((await query()).output).toContain('Archive started.');
    expect((await query()).output).toContain('Nothing is running');
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
    expect(center.active(sessionId)).toMatchObject([{ attempt: 2 }]);
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  it('retains a completed deliverable when its supporting command later expires', async () => {
    const shell = launch(first().id, 350);
    tool(first().id);
    manager.emit('task_completed', { type: 'task_completed', sessionId,
      data: { taskId: first().id, outcome: { status: 'done' }, conclusion: 'The slides were delivered.' } });
    await expired(shell);
    const result = await query();
    expect(result.output).toContain('The slides were delivered.');
    expect(result.meta).toMatchObject({ sessionTask: { tasks: [{ status: 'completed', commandTimedOut: true, delivered: true }] } });
    expect(result.output).toContain('Nothing is running');
    expect(first().status).toBe('completed');
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
    expect(await retryFromNotice('backup', 'Weekly backup', 'Run the backup again')).toMatchObject({ outcome: 'accepted' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  describe('a helper that ends by itself after its command hit the limit', () => {
    const report = 'It ran for about 30 minutes and ended in a failed state. The script itself needs attention.';
    const outcomes = [
      ['task_completed', 'done'], ['task_completed', undefined], ['task_error', 'partial'], ['task_error', 'failed'],
    ] as const;
    async function assignScript(key = 'weekly') {
      expect(await delegate(key, 'Weekly archive', key, 'Run ./weekly.sh in the background and report how it ends.')).toMatchObject({ outcome: 'accepted' });
      writeFileSync(join(workspace, 'weekly.sh'), '#!/bin/sh\nsleep 10\n', { mode: 0o700 });
      return center.active(sessionId).at(-1)!.id;
    }
    function settle(type: 'task_completed' | 'task_error', taskId: string, status?: string) {
      manager.emit(type, { type, sessionId, data: { taskId, ...(type === 'task_error' ? { error: report } : { conclusion: report }),
        ...(status && { outcome: { status, reason: 'It ran and ended in a failed state.' } }) } });
    }
    const row = (id: string) => getBackgroundTaskLedger().getTask(id)!;

    it.each((['zh', 'en'] as const).flatMap((locale) => outcomes.map((outcome) => [locale, ...outcome] as const)))(
      'gives the limit as the reason in %s, also when it reports %s with %s', async (locale, type, outcome) => {
        language = locale;
        const t = { zh, en }[locale];
        const limit = getHeldBackgroundShellCopy(locale).timeout(200 / 60_000);
        const id = await assignScript();
        await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh'));
        tool(id, undefined, 'Process', { action: 'output' });
        tool(id, undefined, 'Blob', { action: 'read_text', file_path: 'weekly.log' });
        tool(id, undefined, 'task_output', { task_id: 'weekly' });
        settle(type, id, outcome);
        await vi.waitFor(() => expect(projected).toHaveBeenCalledOnce());

        const [task, status] = projected.mock.calls[0];
        expect(status).toBe('failed');
        expect(task).toMatchObject({ status: 'failed', commandLimitMs: 200, stopped: { content: limit, kind: 'error' } });
        // The chat line, the wake of the main conversation and the expanded row all read these.
        for (const text of [task.resultText, task.detail, row(id).metadata?.resultMarkdown]) {
          expect(text).toMatch(new RegExp(`^${limit.replace(/[()]/g, '\\$&')}\n\n[^]*needs attention`));
        }
        expect(row(id)).toMatchObject({ status: 'failed', metadata: { commandTimedOut: true } });
        expect(row(id).failure?.outcome).toBeUndefined();
        expect(backgroundTaskFailureCopy(row(id), t)).toBe(t.sessionTaskPresentation.commandTimedOut);
        // The status answer gives the limit once, then the helper's own words.
        const answer = (await query()).output;
        expect(answer.split(limit)).toHaveLength(2);
        expect(answer).toMatch(/needs attention/);
        // The stopped task is still the one a click runs again.
        expect(await retryFromNotice('again', 'Run again', 'Run ./weekly.sh again.', 'rerun')).toMatchObject({ outcome: 'accepted' });
      });

    it('keeps the result of a helper that did more than run the command', async () => {
      const id = await assignScript();
      tool(id, undefined, 'Write', { file_path: 'summary.md' });
      await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh'));
      settle('task_completed', id, 'done');
      expect(row(id)).toMatchObject({ status: 'completed', metadata: { resultMarkdown: report } });
      expect(row(id).metadata).not.toHaveProperty('commandTimedOut');
    });

    it('keeps an answer given beside a command that the assignment never named', async () => {
      await expired(launch(first().id, 200, 'sh -c "sleep 10"', './preview.sh'));
      settle('task_completed', first().id, 'done');
      expect(row(first().id)).toMatchObject({ status: 'completed', metadata: { resultMarkdown: report } });
    });

    it('leaves a task the user stopped as stopped', async () => {
      const id = await assignScript();
      await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh'));
      manager.emit('task_cancelled', { type: 'task_cancelled', sessionId, data: { taskId: id } });
      expect(row(id).status).toBe('cancelled');
      expect(row(id).metadata).not.toHaveProperty('commandTimedOut');
    });

    describe('a helper that ends while its command is still running', () => {
      const added = () => vi.spyOn(getSessionManager(), 'addMessageToSession').mockResolvedValue(undefined);
      const quiet = () => new Promise((resolve) => setTimeout(resolve, 50));
      function end(id: string, how: 'cancelled' | 'completed' | 'failed') {
        if (how === 'cancelled') manager.emit('task_cancelled', { type: 'task_cancelled', sessionId, data: { taskId: id, detail: 'You declined this step.' } });
        // Any later step means that the helper no longer waits for its command.
        else { tool(id, undefined, 'Process', { action: 'poll' }); settle(how === 'failed' ? 'task_error' : 'task_completed', id); }
      }

      it.each((['zh', 'en'] as const).flatMap((locale) => (['cancelled', 'completed', 'failed'] as const).map((how) => [locale, how] as const)))(
        'tells the chat once when the time limit ends that command (%s, %s)', async (locale, how) => {
          language = locale;
          const notes = added();
          const id = await assignScript();
          const shell = launch(id, 400, 'sh ./weekly.sh', './weekly.sh');
          end(id, how);
          expect(row(id).status).toBe(how);
          expect(notes).not.toHaveBeenCalled();
          await expired(shell);
          await vi.waitFor(() => expect(notes).toHaveBeenCalledOnce());
          expect(notes.mock.calls[0]).toEqual([sessionId, expect.objectContaining({
            id: `background-task-stopped-${id}-limit`, role: 'system',
            content: expect.stringMatching(locale === 'zh' ? /^「.+」：/ : /^".+": /),
            metadata: { backgroundTaskStopped: { taskId: id, kind: how === 'cancelled' ? 'cancelled' : 'error', keepInTranscript: true } },
          })]);
          expect(notes.mock.calls[0][1].content).toContain(getHeldBackgroundShellCopy(locale).timeout(400 / 60_000));
        });

      it('says nothing more when the user stopped the command', async () => {
        const notes = added();
        const id = await assignScript();
        const shell = launch(id, 5_000, 'sh ./weekly.sh', './weekly.sh');
        end(id, 'cancelled');
        killBackgroundTask(shell);
        await vi.waitFor(() => expect(getBackgroundTask(shell)?.status).not.toBe('running'));
        await quiet();
        expect(notes).not.toHaveBeenCalled();
      });

      it('leaves a helper that is still working when the limit comes to its own report', async () => {
        const notes = added();
        const id = await assignScript();
        await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh'));
        settle('task_completed', id, 'done');
        await quiet();
        expect(notes).not.toHaveBeenCalled();
      });

      it('adds no note for a helper that a re-run has replaced', async () => {
        const notes = added();
        const id = await assignScript();
        await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh'));
        expect(await retryFromNotice('again', 'Weekly archive', 'Run ./weekly.sh in the background again.', 'weekly')).toMatchObject({ outcome: 'accepted' });
        expect(row(id).status).toBe('cancelled');
        await quiet();
        expect(notes).not.toHaveBeenCalled();
      });
    });

    it('corrects the row of a helper that left before its command hit the limit', async () => {
      const id = await assignScript();
      const shell = launch(id, 500, 'sh ./weekly.sh', './weekly.sh');
      tool(id, undefined, 'Process', { action: 'poll' });
      settle('task_completed', id, 'done');
      expect(row(id).status).toBe('completed');
      await expired(shell);
      expect(row(id)).toMatchObject({ status: 'failed', metadata: { commandTimedOut: true } });
      expect(row(id).metadata?.resultMarkdown).toContain('time limit');
    });
  });

  describe('a helper that goes on after its command hit the limit', () => {
    const copy = () => getHeldBackgroundShellCopy(language);
    const stopped = (again: boolean) => copy().stoppedEarlier(200 / 60_000, again);
    const visible = async () => {
      const spy = vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValue([{ id: 'one-turn', role: 'user', content: rerun, timestamp: Date.now() }]);
      try {
        const { output, meta } = await query();
        return { output, model: modelVisibleToolOutput({ output, metadata: meta }) };
      } finally {
        spy.mockRestore();
      }
    };

    it.each(['zh', 'en'] as const)('says in %s that the earlier run stopped and that a new one has started, and starts no third', async (locale) => {
      language = locale;
      const id = first().id;
      await expired(startScript());
      const again = launch(id, 20_000, 'sleep 20', './weekly.sh > weekly.log 2>&1');
      const { output, model } = await visible();
      expect(output).toContain(stopped(true));
      expect(output).not.toContain(copy().timeout(200 / 60_000));
      expect(model).toContain(copy().stoppedEarlierGuidance(true));
      expect(model).not.toContain('delegate_task');
      // The short answer to a second check in the same turn keeps the fact.
      expect((await visible()).output).toContain(stopped(true));

      // A click whose draft has a new key, title and lane still finds the run the helper started.
      const receipt = await noticeReceipt('fresh', 'Run it once more', 'Run ./weekly.sh in the background.', 'other');
      expect(receipt.meta).toMatchObject({ sessionTask: { outcome: 'reused' }, modelGuidance: copy().stoppedEarlierGuidance(true) });
      expect(receipt.output).toContain(stopped(true));
      expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
      expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
      expect(getBackgroundTask(again)?.status).toBe('running');
    });

    it.each(['zh', 'en'] as const)('says in %s that the command stopped while the helper does something else', async (locale) => {
      language = locale;
      await expired(startScript());
      launch(first().id, 20_000, 'sleep 20', './report.sh');
      const { output, model } = await visible();
      expect(output).toContain(stopped(false));
      expect(output).not.toContain(stopped(true));
      expect(model).toContain(copy().stoppedEarlierGuidance(false));
    });

    it('says it too while the helper is in the middle of a step of its own', async () => {
      await expired(startScript());
      manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: 'edit', name: 'Edit', arguments: { file_path: 'notes.md' } } }, first().id);
      expect((await visible()).output).toContain(stopped(false));
    });

    it('goes back to the plain limit when the new run hits it as well', async () => {
      const id = first().id;
      await expired(startScript());
      await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh'));
      const { output } = await visible();
      expect(output).toContain(copy().timeout(200 / 60_000));
      expect(output).not.toContain(stopped(true));
    });

    it('says nothing about a limit for a command that never hit one', async () => {
      launch(first().id, 20_000, 'sleep 20', './weekly.sh');
      const { output, model } = await visible();
      expect(output).not.toMatch(/time limit|运行时限/);
      expect(model).not.toMatch(/time limit|运行时限/);
    });
  });

  it('new key with same title replaces the stopped helper ahead of queued work', async () => {
    const shell = launch(first().id);
    expect(await delegate('other', 'Budget review')).toMatchObject({ outcome: 'queued' });
    await expired(shell);
    expect(await delegate('fresh')).toMatchObject({ outcome: 'accepted' });
    expect(center.active(sessionId)).toMatchObject([{ status: 'queued' }, { status: 'running', submissionKey: 'fresh' }]);
  });

  it('keeps a running command reused and a new key for that deliverable already running', async () => {
    launch(first().id, 20_000);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(await delegate('fresh')).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  it.each([true, false])('any live command prevents retry, helper relaunched last = %s', async (last) => {
    const id = first().id;
    if (!last) launch(id, 20_000);
    await expired(launch(id));
    if (last) launch(id, 20_000);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    const status = await query();
    expect(modelVisibleToolOutput({ output: status.output, metadata: status.meta })).not.toContain('delegate_task');
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
  });

  it('a newer successful command supersedes an earlier timeout', async () => {
    await expired(launch(first().id));
    const shell = launch(first().id, 5000, 'true');
    await vi.waitFor(() => expect(getBackgroundTask(shell)?.status).toBe('completed'));
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    complete(first().id);
    expect(first().status).toBe('completed');
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
  });

  it('waits for the final result check before same-key admission', async () => {
    let finish!: () => void;
    const check = new Promise<Record<string, boolean>>((resolve) => { finish = () => resolve({}); });
    vi.mocked(turnJudgeReady).mockReturnValueOnce(true);
    vi.mocked(readTurnSignals).mockReturnValueOnce(check);
    await expired(launch(first().id));
    complete(first().id);
    expect(readTurnSignals).toHaveBeenCalledOnce();
    const retry = delegate();
    await new Promise((resolve) => setImmediate(resolve));
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    finish();
    expect(await retry).toMatchObject({ outcome: 'accepted' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  // The recorded draft whose click only got "the pool is full": a new key on a new lane, while the stopped
  // command's own helper held one of the four slots.
  const recordedDraft = '用户要求重新运行之前因达到 30 分钟运行时限而被停止的备份任务。请在后台用 Bash 以 run_in_background 方式运行 ./weekly.sh'
    + '（脚本位于会话工作目录 /Volumes/none/zh-D 下，若该路径不存在，请在该工作区及其上级目录中查找 weekly.sh 后再运行；找不到脚本就如实报告找不到，'
    + '不要凭空创建脚本）。不要设置 timeout。脚本运行结束后（成功或失败）如实报告退出状态和关键输出。';

  it.each([['zh', false], ['en', false], ['en', true]] as const)(
    'one click ends the stopped command\'s own helper when it fills the pool, without a question (%s, host hand-off %s)', async (locale, handoff) => {
      language = locale;
      const id = first().id;
      await expired(startScript());
      await occupyFromOtherSessions(3);
      const ledger = getBackgroundTaskLedger();
      ledger.drainNotifications(sessionId);
      const pool = getSessionTaskConcurrencyPool();
      expect(pool.runningCount()).toBe(4);
      const running: number[] = [];
      manager.startBackgroundTask.mockImplementation(async () => { running.push(pool.runningCount()); });
      const starts = manager.startBackgroundTask.mock.calls.length;
      const retry = await noticeReceipt('rerun-a', '重新在后台运行备份脚本', recordedDraft, 'rerun', handoff ? { handoffQueueWhenFull: true } : {});
      expect(retry.meta?.sessionTask).toMatchObject({ outcome: 'accepted' });
      expect(retry.output).toContain(locale === 'zh' ? '「Backup」已重新开始' : '"Backup" has started again');
      expect(promptUserInChat).not.toHaveBeenCalled();
      expect(manager.startBackgroundTask).toHaveBeenCalledTimes(starts + 1);
      expect(manager.startBackgroundTask.mock.calls.at(-1)![2]).toContain('Use Bash once with command "./weekly.sh"');
      expect(running).toEqual([4]);
      expect(manager.cancelBackgroundTask.mock.calls).toEqual([[id, 'idle-reaped']]);
      expect(center.active(sessionId)).toMatchObject([{ submissionKey: 'rerun-a', status: 'running' }]);
      expect(ledger.getTask(id)).toMatchObject({ status: 'cancelled', metadata: { commandTimedOut: true } });
      expect(ledger.getTask(id)?.failure).toBeUndefined();
      expect(ledger.drainNotifications(sessionId)).toEqual([]);
      expect(projected).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(wakeFailure).not.toHaveBeenCalled();
    });

  it('waits for the final result check of the helper that fills the pool', async () => {
    let finish!: () => void;
    vi.mocked(turnJudgeReady).mockReturnValueOnce(true);
    vi.mocked(readTurnSignals).mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({}); }));
    await expired(startScript());
    await occupyFromOtherSessions(3);
    complete(first().id);
    const retry = retryFromNotice('rerun-a', 'Run again', recordedDraft, 'rerun');
    await new Promise((resolve) => setImmediate(resolve));
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(4);
    finish();
    expect(await retry).toMatchObject({ outcome: 'accepted' });
    expect(first().status).toBe('failed');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(promptUserInChat).not.toHaveBeenCalled();
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(5);
  });

  it('gives the freed slot to work that already waits elsewhere and queues the re-run instead of asking', async () => {
    await expired(startScript());
    const others = await occupyFromOtherSessions(3);
    const own = sessionId;
    sessionId = others[0];
    const waiting = await executeDelegateTask({ submission_key: 'waiting', title: 'Waiting', lane_key: 'waiting', prompt: 'Prepare the rota',
      short_name: 'Rota' }, context(), allow, undefined, { handoffQueueWhenFull: true });
    sessionId = own;
    expect(waiting.ok && waiting.meta?.sessionTask).toMatchObject({ outcome: 'queued' });
    expect(await retryFromNotice('rerun-a', 'Run again', recordedDraft, 'rerun')).toMatchObject({ outcome: 'queued' });
    expect(getSessionTaskConcurrencyPool().runningCount()).toBe(4);
    expect(center.active(others[0])).toMatchObject([{ status: 'running' }, { submissionKey: 'waiting', status: 'running' }]);
    expect(promptUserInChat).not.toHaveBeenCalled();
    manager.emit('task_completed', { type: 'task_completed', sessionId: others[1],
      data: { taskId: center.active(others[1])[0].id, conclusion: 'Done.' } });
    await vi.waitFor(() => expect(center.active(sessionId)).toMatchObject([{ submissionKey: 'rerun-a', status: 'running' }]));
    expect(getSessionTaskConcurrencyPool().runningCount()).toBe(4);
  });

  it.each([
    ['the pool is full of other live work', recordedDraft, 'settled'],
    ['the draft names other work', 'Run report.sh again.', 'open'],
  ])('still asks and ends nothing when %s', async (_, plan, helper) => {
    const id = first().id;
    await expired(startScript());
    if (helper === 'settled') { tool(id); complete(id); }
    await occupyFromOtherSessions(helper === 'settled' ? 4 : 3);
    const starts = manager.startBackgroundTask.mock.calls.length;
    expect(await retryFromNotice('rerun-a', 'Run again', plan, 'rerun')).toMatchObject({ outcome: 'declined' });
    expect(promptUserInChat).toHaveBeenCalledOnce();
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(starts);
    expect(first().status).toBe(helper === 'settled' ? 'failed' : 'running');
    expect(getSessionTaskConcurrencyPool().runningCount()).toBe(4);
  });

  it('asks nothing, ends nothing and starts nothing in a full pool when the helper launched the command again', async () => {
    const id = first().id;
    await expired(startScript());
    launch(id, 20_000, 'sh ./weekly.sh', './weekly.sh');
    await occupyFromOtherSessions(3);
    const starts = manager.startBackgroundTask.mock.calls.length;
    expect(await retryFromNotice('rerun-a', 'Run again', recordedDraft, 'rerun')).toMatchObject({ outcome: 'reused' });
    expect(promptUserInChat).not.toHaveBeenCalled();
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(starts);
    expect(first().status).toBe('running');
    expect(getSessionTaskConcurrencyPool().runningCount()).toBe(4);
  });

  it('a second click still finds the script after the re-run also reached its limit', async () => {
    await expired(startScript());
    await retryFromNotice('rerun-a', 'Run again', recordedDraft, 'rerun-a');
    const second = center.active(sessionId).at(-1)!.id;
    for (const id of [first().id, second]) { if (id === second) await expired(launch(id, 200, 'sh ./weekly.sh', './weekly.sh')); tool(id); complete(id); }
    expect(await retryFromNotice('rerun-b', 'Run again', recordedDraft, 'rerun-b')).toMatchObject({ outcome: 'accepted' });
    const sent = manager.startBackgroundTask.mock.calls.at(-1)![2];
    expect(sent).toContain('Use Bash once with command "./weekly.sh"');
    expect(sent).toContain('Archive weekly reports');
  });

  it('session full of other live tasks still requires a choice and never starts a third', async () => {
    const shell = launch(first().id);
    tool(first().id);
    complete(first().id);
    await expired(shell);
    for (const key of ['accounting', 'review']) {
      expect(await delegate(key, key, key)).toMatchObject({ outcome: 'accepted' });
      launch(center.active(sessionId).at(-1)!.id, 20_000);
    }
    expect(await delegate()).toMatchObject({ outcome: 'declined' });
    expect(promptUserInChat).toHaveBeenCalledOnce();
    expect(center.active(sessionId).filter((task) => task.status === 'running')).toHaveLength(2);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['files', 'queued'], ['new-lane', 'accepted'],
  ])('a delegation nobody clicked for leaves the helper alone on lane %s', async (lane, outcome) => {
    await expired(startScript());
    expect(await delegate('next', 'Run the archive again', lane, 'Run ./weekly.sh again.')).toMatchObject({ outcome });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(first()).toMatchObject({ status: 'running' });
  });
});
