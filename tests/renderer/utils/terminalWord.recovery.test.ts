import { describe, expect, it } from 'vitest';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import { buildRunUiState } from '../../../src/renderer/utils/runWorkbenchProjection';
import {
  classifyToolSteps,
  countToolSteps,
  resolveBackgroundTerminalKey,
  resolveRunTerminalKey,
} from '../../../src/renderer/utils/terminalWord';

type Step = { metadata?: Record<string, unknown>; name: string; arguments: Record<string, unknown>; success: boolean; pending?: boolean; streaming?: boolean };
const read = (path: string, success: boolean): Step => ({ name: 'Read', arguments: { file_path: path }, success });
const bash = (command: string, success: boolean): Step => ({ name: 'Bash', arguments: { command }, success });

const cases: { name: string; steps: Step[]; outcome: string; failed: number }[] = [
  { name: 'recovered same-tool retry on a.pdf', steps: [read('a.pdf', false), read('a.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered different-tool Bash then Read on a.pdf', steps: [bash('pdftotext a.pdf -', false), read('a.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'unresolved failure with no later matching success', steps: [read('a.pdf', false), { name: 'List', arguments: {}, success: true }], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'every finished step failed', steps: [read('a.pdf', false), read('b.pdf', false)], outcome: 'failed-tool', failed: 2 },
  { name: 'failure on a.pdf and success only on b.pdf still warns', steps: [read('a.pdf', false), read('b.pdf', true)], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'earlier success cannot recover a later failure', steps: [read('a.pdf', true), read('a.pdf', false)], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'one of three PDFs remains unread', steps: [read('a.pdf', false), read('b.pdf', false), read('c.pdf', true), read('a.pdf', true)], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'recovered quoted command path with spaces and normalized basename', steps: [bash('pdftotext "./contracts/旧版/../合同 A.pdf" -', false), read('/workspace/contracts/合同 A.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered filename inside a quoted Bash script', steps: [bash(`python -c "open('a.pdf').read()"`, false), read('a.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered command option target', steps: [bash('convert --input="a.pdf"', false), read('a.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered Windows path and camel-case argument', steps: [{ name: 'Read', arguments: { filePath: 'C:\\contracts\\a.pdf' }, success: false }, read('a.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered overlapping target arrays', steps: [{ name: 'Read', arguments: { path: ['a.pdf', 'b.pdf'] }, success: false }, read('b.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered URL across tools', steps: [{ name: 'Fetch', arguments: { url: 'https://example.test/contracts/a.pdf' }, success: false }, { name: 'Download', arguments: { url: 'https://example.test/contracts/a.pdf' }, success: true }], outcome: 'completed', failed: 0 },
  { name: 'recovered pattern target', steps: [{ name: 'Search', arguments: { pattern: 'a.pdf' }, success: false }, read('a.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'recovered same tool with no targets', steps: [{ name: 'List', arguments: {}, success: false }, { name: 'List', arguments: {}, success: true }], outcome: 'completed', failed: 0 },
  { name: 'different untargeted tools do not recover', steps: [{ name: 'List', arguments: {}, success: false }, { name: 'Search', arguments: {}, success: true }], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'targeted success cannot recover untargeted failure', steps: [{ name: 'Read', arguments: {}, success: false }, read('a.pdf', true)], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'pending success cannot recover a failure', steps: [read('a.pdf', false), { ...read('a.pdf', true), pending: true }], outcome: 'failed-tool', failed: 1 },
  { name: 'streaming success cannot recover a failure', steps: [read('a.pdf', false), { ...read('a.pdf', true), streaming: true }], outcome: 'failed-tool', failed: 1 },
  { name: 'cd directory shared by two commands does not recover a different file', steps: [bash('cd "/ws/合同" && pdftotext 合同A.pdf -', false), bash('cd "/ws/合同" && pdftotext 合同B.pdf -', true)], outcome: 'completed-with-warnings', failed: 1 },
  { name: '/dev/null redirection sink does not link commands', steps: [bash('pdftotext /ws/合同A.pdf - 2>/dev/null', false), bash('ls /ws/x 2>/dev/null', true)], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'cd command failure recovered by Read of the same file', steps: [bash('cd "/ws/合同" && pdftotext 合同A.pdf -', false), read('/ws/合同/合同A.pdf', true)], outcome: 'completed', failed: 0 },
  { name: 'failed npm test is not recovered by an unrelated later Bash command', steps: [bash('npm test', false), bash('git status', true)], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'failed npm test is recovered by the identical command rerun', steps: [bash('npm test', false), bash('npm test', true)], outcome: 'completed', failed: 0 },
  { name: 'same file name in different directories does not recover', steps: [{ name: 'Edit', arguments: { file_path: 'src/a/index.ts' }, success: false }, { name: 'Edit', arguments: { file_path: 'src/b/index.ts' }, success: true }], outcome: 'completed-with-warnings', failed: 1 },
  { name: 'relative path recovered by absolute path of the same file', steps: [read('src/a/index.ts', false), read('/ws/src/a/index.ts', true)], outcome: 'completed', failed: 0 },
  { name: 'differently spelled typo stays unresolved', steps: [read('aa.pdf', false), read('a.pdf', true)], outcome: 'completed-with-warnings', failed: 1 },
];

function project(steps: Step[]) {
  const projection: TraceProjection = {
    sessionId: 'contracts', activeTurnIndex: 0,
    turns: [{
      turnId: 'contracts-turn', turnNumber: 1, startTime: 100, status: 'completed',
      nodes: steps.map((step, index) => ({
        id: `node-${index}`, type: 'tool_call', content: '', timestamp: 100 + index,
        toolCall: {
          id: `call-${index}`, name: step.name, args: step.arguments, success: step.success, metadata: step.metadata,
          result: step.pending ? undefined : 'finished', _streaming: step.streaming,
        },
      })),
    }],
  };
  return buildRunUiState({ projection, sessionId: 'contracts', sessionStatus: 'idle' });
}

for (const source of ['foreground projection', 'background stored results', 'background merged results'] as const) {
  describe(source, () => {
    it.each(cases)('$name', ({ steps, outcome, failed }) => {
      const finished = steps.filter((step) => !step.pending && !step.streaming).length;
      if (source === 'foreground projection') {
        const run = project(steps);
        expect(run.toolStepOutcome).toEqual({ failed, total: finished });
        // A streaming/pending call keeps a foreground run live; the completed word is asserted only after it finishes.
        expect(resolveRunTerminalKey(run)).toBe(steps.some((step) => step.pending || step.streaming) ? null : outcome);
      } else {
        const toolCalls = steps.map((step, index) => ({
          id: `call-${index}`, name: step.name, arguments: step.arguments, _streaming: step.streaming,
          ...(source === 'background merged results' && !step.pending ? { result: { success: step.success } } : {}),
        }));
        const toolResults = steps.flatMap((step, index) => step.pending ? [] : [{ toolCallId: `call-${index}`, success: step.success }]);
        const result = countToolSteps([{ toolCalls }, { toolResults }]);
        expect(result).toEqual({ failed, total: finished });
        expect(resolveBackgroundTerminalKey({ status: 'completed' }, { toolStepOutcome: result })).toBe(outcome);
        expect(resolveRunTerminalKey({ status: 'completed', toolStepOutcome: result })).toBe(outcome);
      }
    });
  });
}

it('a sealed bash that never ran does not mark the finished deliverable incomplete', () => {
  const projection: TraceProjection = {
    sessionId: 'deck', activeTurnIndex: 0,
    turns: [{
      turnId: 'deck-turn', turnNumber: 1, startTime: 100, status: 'completed',
      nodes: [
        { id: 'user', type: 'user', content: '把表做成汇报', timestamp: 100 },
        {
          id: 'bash', type: 'tool_call', content: '', timestamp: 101,
          toolCall: {
            id: 'bash-1', name: 'Bash',
            args: { command: 'ls 门店销售汇报-2026Q3.pptx' },
            success: false, result: '未执行',
            metadata: { skipped: true, bounced: true, code: 'TOOL_DISABLED_FOR_RUN' },
          },
        },
        {
          id: 'glob', type: 'tool_call', content: '', timestamp: 102,
          toolCall: {
            id: 'glob-1', name: 'Glob', args: { pattern: '**/*.pptx' },
            success: true, result: '门店销售汇报-2026Q3.pptx',
          },
        },
      ],
    }],
  };
  const run = buildRunUiState({ projection, sessionId: 'deck', sessionStatus: 'idle' });
  expect(run.toolStepOutcome).toEqual({ failed: 0, total: 2 });
  expect(resolveRunTerminalKey(run)).toBe('completed');
});

it('a bash that actually ran and failed still warns even if the seal flag is also set', () => {
  const projection: TraceProjection = {
    sessionId: 'deck', activeTurnIndex: 0,
    turns: [{
      turnId: 'deck-turn', turnNumber: 1, startTime: 100, status: 'completed',
      nodes: [{
        id: 'bash', type: 'tool_call', content: '', timestamp: 101,
        toolCall: {
          id: 'bash-1', name: 'Bash', args: { command: 'python3 build.py' },
          success: false, result: 'exit 1',
          metadata: { skipped: true, executed: true },
        },
      }],
    }],
  };
  const run = buildRunUiState({ projection, sessionId: 'deck', sessionStatus: 'idle' });
  expect(run.toolStepOutcome).toEqual({ failed: 1, total: 1 });
  expect(resolveRunTerminalKey(run)).toBe('failed-tool');
});

it('background result arrival order cannot turn an earlier success into a later retry', () => {
  const result = countToolSteps([
    { toolCalls: [
      { id: 'first', name: 'Read', arguments: { path: 'a.pdf' } },
      { id: 'second', name: 'Read', arguments: { path: 'a.pdf' } },
    ] },
    { toolResults: [{ toolCallId: 'second', success: false }, { toolCallId: 'first', success: true }] },
  ]);
  expect(resolveBackgroundTerminalKey({ status: 'completed' }, { toolStepOutcome: result })).toBe('completed-with-warnings');
});

describe('failed foreground read recovered by a background delegate_task', () => {
  type LedgerTask = NonNullable<Parameters<typeof buildRunUiState>[0]['backgroundTasks']>[number];
  const delegate = (prompt: string, id = 'deleg-1') => ({ id, name: 'delegate_task', arguments: { title: 'read', prompt }, success: true });
  const task = (over: Partial<LedgerTask> = {}): LedgerTask => ({ toolCallId: 'deleg-1', status: 'completed', ...over });
  const run = (calls: Array<{ id?: string; name: string; arguments: Record<string, unknown>; success: boolean }>, tasks: LedgerTask[]) => {
    const projection: TraceProjection = {
      sessionId: 's', activeTurnIndex: 0,
      turns: [{
        turnId: 't', turnNumber: 1, startTime: 1, status: 'completed',
        nodes: calls.map((call, index) => ({
          id: `n-${index}`, type: 'tool_call', content: '', timestamp: 1 + index,
          toolCall: { id: call.id ?? `c-${index}`, name: call.name, args: call.arguments, success: call.success, result: 'done' },
        })),
      }],
    };
    return resolveRunTerminalKey(buildRunUiState({ projection, sessionId: 's', sessionStatus: 'idle', backgroundTasks: tasks }));
  };
  const failedRead = { ...read('a.pdf', false) };

  it('completed delegation naming the failed file recovers the step', () => {
    expect(run([failedRead, delegate('请读取 /ws/contracts/a.pdf 并总结')], [task()])).toBe('completed');
    expect(run([failedRead, delegate('Read a.pdf and summarize it')], [task()])).toBe('completed');
  });

  it.each(['running', 'queued', 'failed', 'cancelled'])('%s delegation keeps the warning', (status) => {
    expect(run([failedRead, delegate('Read a.pdf')], [task({ status: status as LedgerTask['status'] })])).toBe('completed-with-warnings');
  });

  it('prompt that does not name the file keeps the warning', () => {
    expect(run([failedRead, delegate('Summarize the contracts')], [task()])).toBe('completed-with-warnings');
    expect(run([failedRead, delegate('Read data.pdf')], [task()])).toBe('completed-with-warnings');
    expect(run([read('src/a/x.ts', false), delegate('Read src/b/x.ts')], [task()])).toBe('completed-with-warnings');
  });

  it('two failed files with only one named keeps the warning', () => {
    expect(run([failedRead, read('b.pdf', false), delegate('Read a.pdf')], [task()])).toBe('completed-with-warnings');
    expect(run([failedRead, read('b.pdf', false), delegate('Read a.pdf and b.pdf')], [task()])).toBe('completed');
  });

  it('completed task with lastToolFailure keeps the warning', () => {
    expect(run([failedRead, delegate('Read a.pdf')], [task({ progress: { lastToolFailure: { toolName: 'Read' } } })])).toBe('completed-with-warnings');
  });

  it('task bound to a different tool call keeps the warning', () => {
    expect(run([failedRead, delegate('Read a.pdf')], [task({ toolCallId: 'other' })])).toBe('completed-with-warnings');
  });

  it('completed task whose own tool calls failed keeps the warning', () => {
    expect(run([failedRead, delegate('Read a.pdf')], [task({ progress: { failedToolCalls: 1 } })])).toBe('completed-with-warnings');
  });

  it('a bare route word or another non-ASCII file name does not name the failed target', () => {
    const url = { name: 'WebFetch', arguments: { url: 'https://example.com/status' }, success: false };
    expect(run([url, delegate('Check the status of the build')], [task()])).toBe('completed-with-warnings');
    expect(run([read('合同.pdf', false), delegate('读取 备份合同.pdf')], [task()])).toBe('completed-with-warnings');
    expect(run([read('合同.pdf', false), delegate('读取 /ws/合同.pdf')], [task()])).toBe('completed');
  });

  it('a delegation that came before the failure recovers nothing', () => {
    expect(run([delegate('Read a.pdf'), failedRead], [task()])).toBe('completed-with-warnings');
  });
});

describe('delegate prompt with a read verb glued to the file name', () => {
  const delegate = (prompt: string) => ({ id: 'deleg-1', name: 'delegate_task', arguments: { prompt }, success: true });
  const tasks = [{ toolCallId: 'deleg-1', status: 'completed' }];
  const outcome = (steps: Array<{ id?: string; name: string; arguments: Record<string, unknown>; success: boolean }>) =>
    resolveRunTerminalKey({ status: 'completed', toolStepOutcome: classifyToolSteps(steps, tasks) });

  it('glued 读取 names and recovers the failed 合同.pdf', () => {
    expect(outcome([read('合同.pdf', false), delegate('读取合同.pdf')])).toBe('completed');
  });

  it('glued 打开 names and recovers the failed 合同.pdf', () => {
    expect(outcome([read('合同.pdf', false), delegate('打开合同.pdf')])).toBe('completed');
  });

  it.each(['请读取合同.pdf', '帮我打开合同.pdf', '帮我分析合同.pdf', '麻烦查看合同.pdf'])(
    '%s recovers 合同.pdf after a polite prefix',
    (prompt) => {
      expect(outcome([read('合同.pdf', false), delegate(prompt)])).toBe('completed');
    },
  );

  // Keep bare 读 out even at sentence start or after punctuation. Otherwise the filename
  // 读书笔记.pdf alone would vouch for a failed read of 书笔记.pdf.
  it.each([
    ['打开完合同.pdf', '合同.pdf'],
    ['分析了合同.pdf', '了合同.pdf'],
    ['分析了合同.pdf', '合同.pdf'],
    ['读者合同.pdf', '者合同.pdf'],
    ['读者合同.pdf', '合同.pdf'],
    ['读书笔记.pdf', '书笔记.pdf'],
    ['读书笔记.pdf', '笔记.pdf'],
    ['读合同.pdf', '合同.pdf'],
    ['abc读取合同.pdf', '合同.pdf'],
  ])('%s does not recover %s', (prompt, target) => {
    expect(outcome([read(target, false), delegate(prompt)])).toBe('completed-with-warnings');
  });

  it('glued noun prefix 备份合同.pdf still does not name 合同.pdf', () => {
    expect(outcome([read('合同.pdf', false), delegate('备份合同.pdf')])).toBe('completed-with-warnings');
  });

  it('a verb glued to a longer name 读取备份合同.pdf does not name 合同.pdf', () => {
    expect(outcome([read('合同.pdf', false), delegate('读取备份合同.pdf')])).toBe('completed-with-warnings');
  });

  it('a longer name ending in verb characters 未读合同.pdf does not name 合同.pdf', () => {
    expect(outcome([read('合同.pdf', false), delegate('未读合同.pdf')])).toBe('completed-with-warnings');
  });

  it('a 读-compound does not name the file starting with its second character', () => {
    expect(outcome([read('取数据.csv', false), delegate('读取数据.csv')])).toBe('completed-with-warnings');
    expect(outcome([read('完数据.csv', false), delegate('读完数据.csv')])).toBe('completed-with-warnings');
    expect(outcome([read('者来信.csv', false), delegate('读者来信.csv')])).toBe('completed-with-warnings');
  });

  it('a verb phrase with an aspect or agent suffix does not name the glued file', () => {
    expect(outcome([read('完合同.pdf', false), delegate('打开完合同.pdf')])).toBe('completed-with-warnings');
    expect(outcome([read('者合同.pdf', false), delegate('审阅者合同.pdf')])).toBe('completed-with-warnings');
  });
});

describe('extensionless file targets recovered by a delegate_task prompt', () => {
  type LedgerTask = NonNullable<Parameters<typeof buildRunUiState>[0]['backgroundTasks']>[number];
  const delegate = (prompt: string, id = 'deleg-1') => ({ id, name: 'delegate_task', arguments: { title: 'read', prompt }, success: true });
  const task = (over: Partial<LedgerTask> = {}): LedgerTask => ({ toolCallId: 'deleg-1', status: 'completed', ...over });
  const run = (calls: Array<{ id?: string; name: string; arguments: Record<string, unknown>; success: boolean }>, tasks: LedgerTask[]) => {
    const projection: TraceProjection = {
      sessionId: 's', activeTurnIndex: 0,
      turns: [{
        turnId: 't', turnNumber: 1, startTime: 1, status: 'completed',
        nodes: calls.map((call, index) => ({
          id: `n-${index}`, type: 'tool_call', content: '', timestamp: 1 + index,
          toolCall: { id: call.id ?? `c-${index}`, name: call.name, args: call.arguments, success: call.success, result: 'done' },
        })),
      }],
    };
    return resolveRunTerminalKey(buildRunUiState({ projection, sessionId: 's', sessionStatus: 'idle', backgroundTasks: tasks }));
  };
  const failedRead = (args: Record<string, unknown>) => ({ name: 'Read', arguments: args, success: false });

  it('completed delegation naming Makefile recovers a failed file_path read', () => {
    expect(run([failedRead({ file_path: 'Makefile' }), delegate('Read Makefile and summarize it')], [task()])).toBe('completed');
  });

  it('completed delegation naming LICENSE recovers a failed path read', () => {
    expect(run([failedRead({ path: 'LICENSE' }), delegate('Read LICENSE and summarize it')], [task()])).toBe('completed');
  });

  it.each(['running', 'failed', 'cancelled'])('%s delegation keeps the warning', (status) => {
    expect(run([failedRead({ file_path: 'Makefile' }), delegate('Read Makefile')], [task({ status: status as LedgerTask['status'] })])).toBe('completed-with-warnings');
  });

  it('failed WebFetch URLs are never file targets, even when the prompt names a URL segment', () => {
    const statusFetch = { name: 'WebFetch', arguments: { url: 'https://example.com/status' }, success: false };
    expect(run([statusFetch, delegate('Check the status of the build')], [task()])).toBe('completed-with-warnings');
    const makeFetch = { name: 'WebFetch', arguments: { url: 'https://example.com/Makefile' }, success: false };
    expect(run([makeFetch, delegate('Read Makefile and summarize it')], [task()])).toBe('completed-with-warnings');
  });

  it('look-alike file names in the prompt do not recover Makefile', () => {
    expect(run([failedRead({ file_path: 'Makefile' }), delegate('Read Makefile.bak')], [task()])).toBe('completed-with-warnings');
    expect(run([failedRead({ file_path: 'Makefile' }), delegate('Read MyMakefile')], [task()])).toBe('completed-with-warnings');
  });

  it('a Search pattern naming Makefile is not a file target', () => {
    const search = { name: 'Search', arguments: { pattern: 'Makefile' }, success: false };
    expect(run([search, delegate('Read Makefile')], [task()])).toBe('completed-with-warnings');
  });

  it('the same extensionless name in a different directory is not recovered', () => {
    expect(run([failedRead({ file_path: 'src/a/Makefile' }), delegate('Read src/b/Makefile')], [task()])).toBe('completed-with-warnings');
  });

  it('a directory path arg is not recovered by a prompt naming a file inside it', () => {
    const listDirectory = { name: 'ListDirectory', arguments: { path: 'docs' }, success: false };
    expect(run([listDirectory, delegate('Read docs/README.md')], [task()])).toBe('completed-with-warnings');
    const grep = { name: 'Grep', arguments: { pattern: 'foo', path: 'src' }, success: false };
    expect(run([grep, delegate('Read src/main.ts')], [task()])).toBe('completed-with-warnings');
  });

  it('a directory path arg is not recovered by a bare mention of its name', () => {
    const listDirectory = { name: 'ListDirectory', arguments: { path: '/ws/my-app' }, success: false };
    expect(run([listDirectory, delegate('Summarize my-app')], [task()])).toBe('completed-with-warnings');
    const grep = { name: 'Grep', arguments: { pattern: 'foo(', path: 'src' }, success: false };
    expect(run([grep, delegate('Search src for foo')], [task()])).toBe('completed-with-warnings');
  });

  it('a file path arg on a file-path tool is still recovered', () => {
    const analyze = { name: 'image_analyze', arguments: { path: '封面' }, success: false };
    expect(run([analyze, delegate('分析 封面')], [task()])).toBe('completed');
  });

  it('two failed files need both names in the prompt', () => {
    const calls = [failedRead({ file_path: 'Makefile' }), failedRead({ file_path: 'a.pdf' })];
    expect(run([...calls, delegate('Read Makefile')], [task()])).toBe('completed-with-warnings');
    expect(run([...calls, delegate('Read Makefile and a.pdf')], [task()])).toBe('completed');
  });
});

const deniedRead = { name: 'mcp__memory-kv__kv_get', arguments: { key: 'weekly-report-draft' }, success: false, metadata: { denialSource: 'user' } };
const deniedCommand = { ...bash('wc -l meeting-notes.md', false), metadata: { hostReason: { code: 'PERMISSION_DENIED_BY_USER', modelText: 'Denied' } } };
const error = bash('npm test', false);

describe('user denial after recovery', () => {
  const cases: { name: string; steps: Step[]; expected: string }[] = [
    { name: 'memory-kv', steps: [deniedRead], expected: 'failed-approval-denied' },
    { name: 'Bash', steps: [deniedCommand], expected: 'failed-approval-denied' },
    { name: 'skipped after denial', steps: [{ ...error, metadata: { skipped: true, hostReason: {
      code: 'PERMISSION_SKIPPED_AFTER_USER_DENIAL', modelText: 'Skipped',
    } } }], expected: 'failed-approval-denied' },
    { name: 'tool error', steps: [error], expected: 'failed-tool' },
    { name: 'mixed failure', steps: [deniedRead, error], expected: 'failed-tool' },
    { name: 'only denial left', steps: [error, { ...error, success: true }, deniedRead], expected: 'failed-approval-denied' },
    { name: 'retried denial', steps: [deniedCommand, bash('wc -l meeting-notes.md', true)], expected: 'completed' },
  ];
  it.each(cases)('$name', ({ steps, expected }) => {
    expect(resolveRunTerminalKey(project(steps))).toBe(expected);
    const calls = steps.map(({ name, arguments: args, success, metadata }, i) => ({
      id: String(i), name, arguments: args, result: { success, metadata },
    }));
    const toolCalls = calls.map(({ id, name, arguments: args }) => ({ id, name, arguments: args }));
    const toolResults = calls.map(({ id, result }) => ({ toolCallId: id, ...result }));
    for (const toolStepOutcome of [countToolSteps([{ toolCalls: calls }]), countToolSteps([{ toolCalls }, { toolResults }])]) {
      expect(resolveBackgroundTerminalKey({ status: 'completed' }, { toolStepOutcome })).toBe(expected);
    }
  });
});
