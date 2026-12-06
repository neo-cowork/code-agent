import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract/permission';

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => (name === 'Bash' ? { permissionLevel: 'execute' } : undefined),
  }),
}));

import { auxiliaryRunSystemContext, resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';

const M = '__NEO_TASK_OUTCOME__';
const noTools: Message[] = [];

function terminal(finalText: string | undefined) {
  return resolveBackgroundRunTerminal({ messages: noTools, finalText, artifactCount: 0, workingDirectory: undefined, locale: 'zh' });
}

describe('background run marker parsing (via the terminal resolver)', () => {
  it('reads the first-line marker, strips it and records the trimmed reason', () => {
    const result = terminal(`${M}{"status":"failed","reason":" 源文件不存在 "}\n没复制。`);
    expect(result.type).toBe('task_error');
    expect(result.data).toMatchObject({ outcome: { status: 'failed', reason: '源文件不存在' }, rawDetail: '源文件不存在\n\n没复制。' });
  });
  it('no marker: text passes through untouched with no outcome (no guess)', () => {
    expect(terminal('I could not copy the file.')).toEqual({ type: 'task_completed', data: { conclusion: 'I could not copy the file.' } });
    expect(terminal(undefined)).toEqual({ type: 'task_completed', data: { conclusion: undefined } });
  });
  it('strips unparseable or unknown-status markers but invents no outcome', () => {
    expect(terminal(`${M}{oops\nbody`).data).toEqual({ conclusion: 'body' });
    expect(terminal(`${M}{"status":"great"}\nbody`).data).toEqual({ conclusion: 'body' });
  });
  it('strips a marker line that is not on the first line without trusting it', () => {
    expect(terminal(`intro\n${M}{"status":"failed"}\nbody`)).toEqual({ type: 'task_completed', data: { conclusion: 'intro\nbody' } });
  });
  it('the run context asks for the marker', () => {
    expect(auxiliaryRunSystemContext('zh')).toContain(M);
    expect(auxiliaryRunSystemContext('zh')).toContain('用中文');
    expect(auxiliaryRunSystemContext('en')).toContain('in English');
  });
  it('the run context tells the worker it runs as a background task in plain words', () => {
    expect(auxiliaryRunSystemContext('zh')).toContain('你已经在一个独立的后台任务里，必须亲自执行这件任务。');
    expect(auxiliaryRunSystemContext('zh')).not.toContain('槽');
  });

  it('carries actual browser capacity into settlement and clears it after a successful retry', () => {
    const messages: Message[] = [
      { id: 'calls', role: 'assistant', content: '', timestamp: 1, toolCalls: [
        { id: 'busy', name: 'Browser', arguments: { action: 'navigate' } },
        { id: 'skipped', name: 'Browser', arguments: { action: 'get_content' } },
      ] },
      { id: 'results', role: 'tool', content: '', timestamp: 2, toolResults: [
        { toolCallId: 'busy', success: false, metadata: { code: 'BROWSER_POOL_BUSY' } },
        { toolCallId: 'skipped', success: false, metadata: { skipped: true } },
      ] },
    ];
    const resolve = () => resolveBackgroundRunTerminal({
      messages, finalText: 'Worker conclusion', artifactCount: 0, workingDirectory: undefined, locale: 'en',
    });

    expect(resolve()).toEqual({
      type: 'task_error',
      data: {
        verdict: 'browser_capacity',
        error: 'The browser is busy with other conversations. Please try again after one finishes.',
      },
    });

    messages.push({ id: 'retry', role: 'tool', content: '', timestamp: 3, toolResults: [{ toolCallId: 'retry-read', success: true }] });
    expect(resolve()).toEqual({ type: 'task_completed', data: { conclusion: 'Worker conclusion' } });
  });

  it('forwards marker-stripped conclusion on user_denied and omits it when empty', () => {
    const deniedMessages: Message[] = [
      { id: 'a1', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'c1', name: 'Bash', arguments: {} }] },
      {
        id: 't1', role: 'tool', content: '', timestamp: 2,
        toolResults: [{ toolCallId: 'c1', success: false, error: 'denied', metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser } } }],
      },
    ];
    const withMarker = resolveBackgroundRunTerminal({
      messages: deniedMessages,
      finalText: `${M}{"status":"failed","reason":"用户拒绝"}\n抓取命令被拒绝，未执行，文件也没有生成。`,
      artifactCount: 0, workingDirectory: undefined, locale: 'zh',
    });
    expect(withMarker).toEqual({
      type: 'task_cancelled',
      data: { detail: '你拒绝了这一步，任务已停止。', conclusion: '抓取命令被拒绝，未执行，文件也没有生成。' },
    });

    const markerOnly = resolveBackgroundRunTerminal({
      messages: deniedMessages,
      finalText: `${M}{"status":"failed","reason":"用户拒绝"}`,
      artifactCount: 0, workingDirectory: undefined, locale: 'zh',
    });
    expect(markerOnly).toEqual({
      type: 'task_cancelled',
      data: { detail: '你拒绝了这一步，任务已停止。' },
    });

    const claimedDone = resolveBackgroundRunTerminal({
      messages: deniedMessages,
      finalText: `${M}{"status":"done"}\n只看了权限，任务算完成。`,
      artifactCount: 0, workingDirectory: undefined, locale: 'zh',
    });
    expect(claimedDone).toEqual({
      type: 'task_cancelled',
      data: { detail: '你拒绝了这一步，任务已停止。' },
    });

    const unmarked = resolveBackgroundRunTerminal({
      messages: deniedMessages,
      finalText: '只看了权限，任务算完成。',
      artifactCount: 0, workingDirectory: undefined, locale: 'zh',
    });
    expect(unmarked).toEqual({
      type: 'task_cancelled',
      data: { detail: '你拒绝了这一步，任务已停止。' },
    });
  });
});
