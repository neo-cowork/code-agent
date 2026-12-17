import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract/permission';

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => ({ bash: { permissionLevel: 'execute' }, write: { permissionLevel: 'write' } })[name.toLowerCase()],
  }),
}));

import { auxiliaryRunSystemContext, resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import { resolveStoppedTaskOutcome } from '../../../src/host/services/commandCenter/sessionTaskStopConclusion';

import { getKeptBrowserRegistry } from '../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import { browserPool } from '../../../src/host/services/infra/browserPool';

const M = '__NEO_TASK_OUTCOME__';
const noTools: Message[] = [];
/** 真做过事的任务：这些用例测的是标记解析，不该被「没动手」的核对带偏。 */
const didWork: Message[] = [{ id: 'w', role: 'tool', content: '', timestamp: 1, toolResults: [{ toolCallId: 'w', success: true, output: 'ok' }] }];

function terminal(finalText: string | undefined) {
  return resolveBackgroundRunTerminal({ messages: didWork, finalText, artifactCount: 0, workingDirectory: undefined, locale: 'zh' });
}

describe('background run marker parsing (via the terminal resolver)', () => {
  it('requires a live park, the waiting-handoff result, and no independent failure', () => {
    const sessionId = 'handoff-outcome';
    const serviceKey = 'handoff-outcome-browser';
    const alive = vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
    const registry = getKeptBrowserRegistry();
    const messages: Message[] = [
      { id: 'calls', role: 'assistant', content: '', timestamp: 1, toolCalls: [
        { id: 'fill', name: 'Browser', arguments: {} },
        { id: 'retry', name: 'Browser', arguments: {} },
        { id: 'command', name: 'bash', arguments: {} },
      ] },
      { id: 'results', role: 'tool', content: '', timestamp: 2, toolResults: [
        { toolCallId: 'fill', success: false, metadata: { code: 'SECRET_REF_ORIGIN_MISMATCH', surfaceSessionState: 'waiting_human' } },
        { toolCallId: 'retry', success: false, metadata: { code: 'SURFACE_SESSION_BUSY' } },
        { toolCallId: 'retry-surface', success: false, metadata: { surfaceExecutionErrorV1: { code: 'SURFACE_SESSION_BUSY' } } },
      ] },
    ];
    const resolve = () => resolveBackgroundRunTerminal({
      messages, finalText: `${M}{"status":"failed"}`, artifactCount: 0, workingDirectory: undefined, locale: 'en', sessionId,
    });
    try {
      expect(resolve().type).toBe('task_error');
      registry.register({ conversationId: sessionId, serviceKey, url: 'http://example.test/login', title: 'Login',
        reason: 'takeover', browserService: { listTabs: () => [{}] } });
      expect(resolve()).toEqual({ type: 'task_waiting_for_user', data: {
        serviceKey, detail: 'The browser is yours — finish there, then press Continue',
      } });
      messages[1].toolResults!.push({ toolCallId: 'command', success: false, metadata: { code: 'COMMAND_FAILED' } });
      expect(resolve()).toMatchObject({ type: 'task_error', data: { error: expect.any(String) } });
      // A later copy of the takeover result cannot hide a separately failed delivery.
      messages[1].toolResults!.push({ toolCallId: 'fill-again', success: false, metadata: { code: 'SECRET_REF_ORIGIN_MISMATCH', surfaceSessionState: 'waiting_human' } });
      expect(resolve().type).toBe('task_error');
      messages[1].toolResults!.splice(3);
      messages[1].toolResults!.push({ toolCallId: 'navigation', success: false, metadata: { code: 'NAVIGATION_FAILED' } });
      expect(resolve().type).toBe('task_error');
    } finally {
      registry.consumeTakeoverPark(sessionId, serviceKey);
      alive.mockRestore();
    }
  });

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
  it('说明全写在标记里、正文留空时，照样把说明交给用户', () => {
    const worked: Message[] = [{ id: 't', role: 'tool', content: '', timestamp: 1, toolResults: [{ toolCallId: 'c', success: true, output: 'ok' }] }];
    const report = (finalText: string, messages = worked) => resolveBackgroundRunTerminal({
      messages, finalText, artifactCount: 0, workingDirectory: undefined, locale: 'zh',
    });
    expect(report(`${M}{"status":"done","reason":"三步都成功","otherWork":"虚拟环境已建好，导入成功。"}`))
      .toMatchObject({ type: 'task_completed', data: { conclusion: '虚拟环境已建好，导入成功。', outcome: { status: 'done' } } });
    expect(report(`${M}{"status":"done","reason":"文件已生成"}`)).toMatchObject({ type: 'task_completed', data: { conclusion: '文件已生成' } });
    // 有正文时以正文为准；没做完的仍是没做完，说明进详情
    expect(report(`${M}{"status":"done","otherWork":"标记里的"}\n正文`)).toMatchObject({ data: { conclusion: '正文' } });
    expect(report(`${M}{"status":"partial","reason":"第三步没成","otherWork":"前两步已完成"}`))
      .toMatchObject({ type: 'task_error', data: { rawDetail: expect.stringContaining('前两步已完成') } });
    // 什么都没说的，不替它编
    expect(report(`${M}{"status":"done"}`).data).not.toHaveProperty('conclusion', expect.any(String));
  });

  it('一次实际操作都没成功却自称做完：内容照给，但先标明没核实；如实说没做成的照旧', () => {
    const call = (name: string, success: boolean, metadata?: Record<string, unknown>): Message[] => [
      { id: 'a', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'c', name, arguments: {} }] },
      { id: 't', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'c', success, metadata }] },
    ];
    const run = (messages: Message[], finalText: string, locale: 'zh' | 'en' = 'zh') => resolveBackgroundRunTerminal({
      messages, finalText, artifactCount: 0, workingDirectory: undefined, locale,
    });
    const made = `${M}{"status":"done","reason":"已拿到输出","otherWork":"整理完成！"}`;
    for (const messages of [noTools, call('Read', false), call('ToolSearch', true), call('sleep_until', true), call('Bash', true, { skipped: true })]) {
      const result = run(messages, made);
      expect(result).toMatchObject({ type: 'task_completed', data: { conclusion: '这个任务没有完成任何实际操作，下面是它自己写的内容，请核对：\n\n整理完成！' } });
      // 下游按措辞判结局时，这句提示不能把任务改判成失败
      expect(resolveStoppedTaskOutcome({ status: 'completed', detail: (result.data as { conclusion?: string }).conclusion }).status).toBe('completed');
    }
    // 自述承认没做成：不加提示，下游照旧改判失败
    for (const admitted of ['抓取失败，网站拒绝访问。', '无法访问该网页。', 'Unable to open the page.']) {
      const { conclusion } = run(call('WebFetch', false), `${M}${JSON.stringify({ status: 'done', otherWork: admitted })}`).data as { conclusion?: string };
      expect(conclusion).toBe(admitted);
      expect(resolveStoppedTaskOutcome({ status: 'completed', detail: conclusion }).status).toBe('failed');
    }
    expect(run(noTools, made, 'en')).toMatchObject({ data: { conclusion: expect.stringMatching(/^This task did not complete any action/) } });
    expect(run(call('Read', true), made)).toMatchObject({ data: { conclusion: '整理完成！' } });
    expect(run(call('Read', false), `${M}{"status":"failed","reason":"没找到文件","otherWork":"找过两个文件夹"}`))
      .toMatchObject({ type: 'task_error', data: { rawDetail: expect.stringContaining('找过两个文件夹') } });
  });

  it('文件没写成、标记里却自称做成时，失败句不能是那句自称', () => {
    const messages: Message[] = [
      { id: 'a', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'w', name: 'Write', arguments: { file_path: 'a.txt' } }] },
      { id: 't', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'w', success: false, error: 'EACCES' }] },
    ];
    const result = resolveBackgroundRunTerminal({
      messages, finalText: `${M}{"status":"done","reason":"文件已生成","otherWork":"文件写好了"}`, artifactCount: 0, workingDirectory: undefined, locale: 'zh',
    });
    expect(result).toMatchObject({ type: 'task_error', data: { error: expect.stringContaining('没有做完') } });
    expect(JSON.stringify(result)).not.toMatch(/文件已生成|文件写好了/);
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

  it('uses the declined command receipt only for a confirmed pre-execution user denial without delivery', () => {
    const resolve = (executionStarted: boolean, denialSource: string, artifactCount = 0) =>
      resolveBackgroundRunTerminal({
        messages: [
          { id: 'call', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'c1', name: 'Bash', arguments: {} }] },
          { id: 'result', role: 'tool', content: '', timestamp: 2, toolResults: [{
            toolCallId: 'c1', success: false, metadata: {
              hostReason: { code: HostReasonCode.PermissionDeniedByUser }, executionStarted, denialSource,
            },
          }] },
        ],
        finalText: `${M}{"status":"failed"}\nNothing was completed.`,
        workingDirectory: undefined, artifactCount, locale: 'en',
      });
    expect(resolve(false, 'user')).toMatchObject({
      type: 'task_cancelled',
      data: { conclusion: 'You declined this command. It did not run, so no file was created by this step.' },
    });
    expect(resolve(true, 'user').data).toMatchObject({ conclusion: 'Nothing was completed.' });
    expect(resolve(false, 'policy').data).toMatchObject({ conclusion: 'Nothing was completed.' });
    expect(resolve(false, 'user', 1).type).not.toBe('task_cancelled');
  });

  it.each(['before', 'after'])('keeps the worker summary when another command ran and failed %s the denial', (order) => {
    const denied: Message[] = [
      { id: 'a1', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'c1', name: 'Bash', arguments: {} }] },
      { id: 't1', role: 'tool', content: '', timestamp: 2, toolResults: [{
        toolCallId: 'c1', success: false, metadata: {
          hostReason: { code: HostReasonCode.PermissionDeniedByUser }, executionStarted: false, denialSource: 'user',
        },
      }] },
    ];
    const failed: Message[] = [
      { id: 'a2', role: 'assistant', content: '', timestamp: 3, toolCalls: [
        { id: 'c2', name: 'Bash', arguments: { command: 'cat missing.txt > report.txt' } },
      ] },
      { id: 't2', role: 'tool', content: '', timestamp: 4, toolResults: [{
        toolCallId: 'c2', success: false, metadata: { code: 'COMMAND_FAILED', executionStarted: true },
      }] },
    ];
    expect(resolveBackgroundRunTerminal({
      messages: order === 'before' ? [...failed, ...denied] : [...denied, ...failed],
      finalText: `${M}{"status":"partial"}\nThe report may be incomplete.`,
      artifactCount: 0, workingDirectory: undefined, locale: 'en',
    })).toMatchObject({ type: 'task_cancelled', data: { conclusion: 'The report may be incomplete.' } });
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
