// A desktop change that was delivered but never confirmed stays "unverified" on every terminal
// result. The verdict itself (status, code, detail) is decided elsewhere and must not move.
import { describe, expect, it } from 'vitest';
import type { Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import { resolveRunTerminalConclusion } from '../../../src/host/task/runTerminalConclusion';

let clock = 0;
const at = (message: Omit<Message, 'id' | 'timestamp'>): Message => ({ id: `m${++clock}`, timestamp: clock, ...message });
const step = (name: string, args: Record<string, unknown>, result: Partial<ToolResult> = {}): Message[] => {
  const call: ToolCall = { id: `c${++clock}`, name, arguments: args };
  return [
    at({ role: 'assistant', content: '', toolCalls: [call] }),
    at({ role: 'tool', content: '', toolResults: [{ success: true, output: 'ok', ...result, toolCallId: call.id }] }),
  ];
};
const target = { pid: 101, window_id: 47 };
const user = at({ role: 'user', content: 'Center the title and send the report.' });
const read = (output = 'The title is centered') => step('mcp__cua-driver__get_window_state', target, { output });
const click = (result?: Partial<ToolResult>) => step('mcp__cua-driver__click', target, result);
const reply = (content = 'I stopped here.', metadata?: Message['metadata']) => at({ role: 'assistant', content, ...(metadata ? { metadata } : {}) });
const reported = (outcome: Record<string, unknown>) => `__NEO_TASK_OUTCOME__${JSON.stringify(outcome)}\nI stopped here.`;

const denied = { success: false, error: 'denied', metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser }, denialSource: 'user' } } as const;
const failedCommand = { success: false, error: 'exit 1', metadata: { code: 'COMMAND_FAILED' } } as const;
const stateClick = { operation: 'act', stateId: 's', mutation: { kind: 'click' } };

/** What else went wrong in the same run, after the click. */
const failures: [name: string, code: string, rest: Message[]][] = [
  ['self-reported failed', 'outcome_not_done', [reply(reported({ status: 'failed' }))]],
  ['self-reported partial', 'outcome_not_done', [reply(reported({ status: 'partial', reason: 'the footer was not changed' }))]],
  ['a scheduled run that reports not done', 'cron_not_done', [reply('<cron_summary>\nI stopped here.\noutcome: not_done\n</cron_summary>')]],
  ['a blocked plan', 'outcome_not_done', [
    ...step('task_create', { status: 'blocked' }, { metadata: { task: { id: 't1', status: 'blocked', blockedReason: 'No printer' } } }), reply(),
  ]],
  ['a failed command', 'delivery_failure', [...step('Bash', { command: 'cat missing.txt' }, failedCommand), reply()]],
  ['a refused file write', 'delivery_failure', [...step('Write', { file_path: 'report.md' }, denied), reply()]],
  ['a later action through another desktop tool that failed', 'computer_use_failed', [...step('computer_use', stateClick, { success: false, error: 'missed' }), reply()]],
  ['a model error', 'model_error', [reply('', { agentError: { category: 'network', rawMessage: 'timeout' } } as Message['metadata'])]],
  ['no final reply', 'no_output', []],
];

describe('foreground terminal result', () => {
  it.each(failures)('keeps the verdict and adds unverified after %s', (_name, code, rest) => {
    const verdict = resolveRunTerminalConclusion([user, ...rest]);
    expect(verdict).toMatchObject({ status: 'error', code });
    expect(verdict).not.toHaveProperty('desktopVerification');
    expect(resolveRunTerminalConclusion([user, ...click(), ...rest])).toEqual({ ...verdict, desktopVerification: 'unverified' });
  });

  it('leaves the field out when the click was confirmed, failed or handed back, whatever else failed', () => {
    const failed = reported({ status: 'failed' }) + '\nThe title is centered';
    const write = click();
    const seen = read();
    const receipt = { writeId: write[0].toolCalls![0].id, readId: seen[0].toolCalls![0].id, status: 'confirmed' as const };
    const handback = click({ metadata: { code: 'SENSITIVE_STEP_HANDBACK' } });
    for (const run of [
      [...write, ...seen, reply(failed, { desktopEvidence: receipt })],
      [...click({ success: false, error: 'missed' }), reply(failed)],
      [...handback, reply(failed)],
      [...read(), reply(failed)],
    ]) {
      expect(resolveRunTerminalConclusion([user, ...run])).toEqual({ status: 'error', code: 'outcome_not_done', detail: 'failed' });
    }
  });

  it('does not carry an earlier turn into a later failure', () => {
    expect(resolveRunTerminalConclusion([user, ...click(), reply(), at({ role: 'user', content: 'Now print it.' }), reply(reported({ status: 'failed' }))]))
      .toEqual({ status: 'error', code: 'outcome_not_done', detail: 'failed' });
  });
});

describe('background terminal result', () => {
  const settle = (messages: Message[]) => resolveBackgroundRunTerminal({
    messages, finalText: messages.at(-1)?.content, artifactCount: 0, workingDirectory: undefined, locale: 'en',
  });
  const rest = (name: string) => failures.find(([title]) => title === name)![2];
  const refused = (code: string) => ({ success: false, error: 'refused', metadata: { hostReason: { code } } });
  // One row for every place the background verdict can return a failure.
  const cases: [name: string, exit: Record<string, unknown>, rest: Message[]][] = [
    ['self-reported failed', { outcome: { status: 'failed' } }, rest('self-reported failed')],
    ['self-reported partial', { outcome: { status: 'partial' } }, rest('self-reported partial')],
    ['a failed command', { rawDetail: expect.stringContaining('cat missing.txt') }, rest('a failed command')],
    ['a mail stopped by a rule', { verdict: 'mail_send_blocked' }, [...step('mail_send', {}, refused(HostReasonCode.PermissionDeniedUserRule)), reply()]],
    ['a folder it could not add', { verdict: 'directory_no_project' }, [
      ...step('request_directory', {}, { success: false, error: 'refused', metadata: { code: 'NO_PROJECT' } }), reply(),
    ]],
    ['a failed file write', { error: 'I stopped here.' }, [...step('Write', { file_path: 'report.md' }, { success: false, error: 'EACCES' }), reply()]],
    ['a later action through another desktop tool that failed', {}, rest('a later action through another desktop tool that failed')],
    ['a model error', {}, rest('a model error')],
  ];

  it.each(cases)('keeps the failure and adds unverified after %s', (_name, exit, after) => {
    const verdict = settle([user, ...after]);
    expect(verdict).toMatchObject({ type: 'task_error', data: exit });
    expect(verdict.data).not.toHaveProperty('desktopVerification');
    expect(settle([user, ...click(), ...after])).toEqual({ type: 'task_error', data: { ...verdict.data, desktopVerification: 'unverified' } });
  });

  it('leaves a run the user stopped by refusing a step alone', () => {
    const terminal = settle([user, ...click(), ...step('Write', { file_path: 'report.md' }, denied), reply()]);
    expect(terminal.type).toBe('task_cancelled');
    expect(terminal.data).not.toHaveProperty('desktopVerification');
  });
});
