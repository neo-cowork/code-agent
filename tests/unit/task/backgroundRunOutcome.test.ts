import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract/permission';

// The real schemas say which argument names the file, so a renamed argument fails here too.
vi.mock('../../../src/host/tools/dispatch/toolResolver', async () => {
  const [{ writeSchema }, { multiEditSchema }, { appendSchema }, { libraryAddSchema }, { readSchema }, { calendarCreateEventSchema }, { webFetchUnifiedSchema }] = await Promise.all([
    import('../../../src/host/tools/modules/file/write.schema'),
    import('../../../src/host/tools/modules/file/multiEdit.schema'),
    import('../../../src/host/tools/modules/file/append.schema'),
    import('../../../src/host/tools/modules/file/libraryAdd.schema'),
    import('../../../src/host/tools/modules/file/read.schema'),
    import('../../../src/host/tools/modules/connectors/calendarCreateEvent.schema'),
    import('../../../src/host/tools/modules/network/webFetchUnified.schema'),
  ]);
  const definitions: Record<string, unknown> = {
    bash: { permissionLevel: 'execute' }, write: writeSchema, edit: multiEditSchema, append: appendSchema,
    library_add: libraryAddSchema, read: readSchema, calendar_create_event: calendarCreateEventSchema, webfetch: webFetchUnifiedSchema,
  };
  return { getToolResolver: () => ({ getDefinition: (name: string) => definitions[name.toLowerCase()] }) };
});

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

describe('a declined file step is named from its own receipt', () => {
  type Step = [id: string, tool: string, file: string, outcome: 'ok' | 'declined' | 'failed' | 'skipped' | 'deferred' | 'timeout' | 'slowSite' | 'noAccess' | 'handedBack' | 'doneByUser' | 'recorded' | 'probed'];
  const results = {
    ok: { success: true },
    declined: { success: false, metadata: {
      hostReason: { code: HostReasonCode.PermissionDeniedByUser }, executionStarted: false, denialSource: 'user',
    } },
    failed: { success: false, error: 'disk full', metadata: { executionStarted: true } },
    slowSite: { success: false, error: 'The operation was aborted due to timeout', metadata: { executionStarted: true } },
    noAccess: { success: false, error: "EACCES: permission denied, open '/ws/c.md'", metadata: { executionStarted: true } },
    timeout: { success: false, metadata: { hostReason: { code: HostReasonCode.PermissionDeniedTimeout }, executionStarted: false } },
    // The host skips what the helper tries next in the same turn. It counts as part of that decline.
    skipped: { success: false, metadata: {
      hostReason: { code: HostReasonCode.PermissionSkippedAfterUserDenial },
    } },
    // As the host returns them: reported as successful, but the step itself never ran.
    handedBack: { success: true, output: 'SENSITIVE_STEP_PAYMENT — I did NOT perform this step. The user chose to skip "Pay" (payment).',
      metadata: { code: 'SENSITIVE_STEP_HANDBACK', outcome: 'skipped', executionStarted: false, sensitiveStepKind: 'payment' } },
    // “I did it” on the approval card. The user may still be about to do it.
    doneByUser: { success: true, metadata: { executionStarted: false } },
    recorded: { success: true, metadata: { code: 'OBSERVE_MODE_RECORDED', observeMode: true, executionStarted: false } },
    // The host answered a read-only command itself. The tool did not start, but the answer is real.
    probed: { success: true, metadata: { readonlyProbePlan: true, executionStarted: false } },
    // A later call of the same batch that the host never started.
    deferred: { success: false, metadata: { skipped: true, blocked: true, deferred: true, code: 'BATCH_TERMINATED' } },
  } as const;
  const steps = (list: Step[]): Message[] => list.flatMap(([id, name, file, outcome], index) => [
    { id: `call-${index}`, role: 'assistant' as const, content: '', timestamp: index, toolCalls: [{
      id, name, arguments: name === 'Bash' ? { command: file } : { file_path: file },
    }] },
    { id: `result-${index}`, role: 'tool' as const, content: '', timestamp: index, toolResults: [{ toolCallId: id, ...results[outcome] }] },
  ]);
  const settle = (list: Step[], finalText: string, locale: 'zh' | 'en' = 'en', artifactCount = 0) => resolveBackgroundRunTerminal({
    messages: steps(list), finalText, artifactCount, workingDirectory: '/ws', locale,
  });

  // The wrap-up is the exact sentence from the real run where the user could not tell that the write was declined.
  const SAVED_NOTHING = 'The three-point summary was not saved to the requested file; I did read the weekly report and have the summary ready.';
  const READ_THEN_DECLINED: Step[] = [
    ['r1', 'Read', '/ws/项目周报.md', 'ok'], ['w1', 'Write', '/outside/summary-d-en.md', 'declined'],
  ];

  it.each([
    ['failed', SAVED_NOTHING], ['failed', 'Reading was declined.'], ['partial', 'Reading was declined.'],
  ])('en %s: names the declined write and the finished read whatever the wrap-up says (%s)', (status, wrapUp) => {
    expect(settle(READ_THEN_DECLINED, `${M}{"status":"${status}","reason":"${wrapUp}"}\n${wrapUp}`)).toEqual({ type: 'task_cancelled', data: {
      detail: 'You declined this step, so the task was stopped.',
      conclusion: 'You declined the request to write “summary-d-en.md”. That step did not run, so it wrote nothing. Files read: “项目周报.md”.',
    } });
  });

  it.each(['failed', 'partial'])('zh %s: names the declined write and the finished read whatever the wrap-up says', (status) => {
    expect(settle(READ_THEN_DECLINED, `${M}{"status":"${status}","reason":"读取被拒绝"}\n读取被拒绝。`, 'zh')).toEqual({ type: 'task_cancelled', data: {
      detail: '你拒绝了这一步，任务已停止。',
      conclusion: '你拒绝了写入文件「summary-d-en.md」。这一步没有执行，因此没有写入。已读取「项目周报.md」。',
    } });
  });

  it('keeps the wrap-up when something else failed too, and not when that was put right', () => {
    const wrapUp = `${M}{"status":"failed"}\nReading b.md was declined as well.`;
    const write: Step = ['w1', 'Write', '/outside/a.md', 'declined'];
    const receipt = 'You declined the request to write “a.md”. That step did not run, so it wrote nothing.';
    expect(settle([['r1', 'Read', '/outside/b.md', 'declined'], write], wrapUp).data)
      .toHaveProperty('conclusion', `${receipt}\nReading b.md was declined as well.`);
    expect(settle([['r1', 'Read', '/ws/typo.md', 'failed'], ['r2', 'Read', '/ws/b.md', 'ok'], write], wrapUp).data)
      .toHaveProperty('conclusion', `${receipt} Files read: “b.md”.`);
  });

  it.each([
    ['skipped', 'the same file', 'Write', '/outside/summary-d-en.md', '', ''],
    ['skipped', 'a command that would write it', 'Bash', 'echo x > /outside/summary-d-en.md', '', ''],
    ['skipped', 'another file', 'Write', '/outside/b.md', ' “b.md” was skipped too.', '另外跳过了「b.md」。'],
    ['deferred', 'another file', 'Write', '/outside/b.md', ' “b.md” was skipped too.', '另外跳过了「b.md」。'],
  ] as const)('does not take a %s step with %s for another failure', (outcome, _label, tool, target, en, zh) => {
    const list: Step[] = [...READ_THEN_DECLINED, ['s1', tool, target, outcome]];
    expect(settle(list, `${M}{"status":"failed"}\nReading was declined.`).data).toHaveProperty('conclusion',
      `You declined the request to write “summary-d-en.md”. That step did not run, so it wrote nothing.${en} Files read: “项目周报.md”.`);
    expect(settle(list, `${M}{"status":"failed"}\n读取被拒绝。`, 'zh').data).toHaveProperty('conclusion',
      `你拒绝了写入文件「summary-d-en.md」。这一步没有执行，因此没有写入。${zh}已读取「项目周报.md」。`);
  });

  it('names three of many files read', () => {
    const reads = [1, 2, 3, 4, 5].map((n): Step => [`r${n}`, 'Read', `/ws/${n}.md`, 'ok']);
    const list: Step[] = [...reads, ['w1', 'Write', '/outside/a.md', 'declined']];
    expect(settle(list, '').data).toHaveProperty('conclusion', expect.stringMatching(/Files read: “1\.md”, “2\.md”, “3\.md” and 2 more\.$/));
    expect(settle(list, '', 'zh').data).toHaveProperty('conclusion', expect.stringMatching(/已读取「1\.md」、「2\.md」、「3\.md」等 5 个文件。$/));
  });

  it.each([
    ['zh', 'Write', '你拒绝了写入文件「周报.md」。这一步没有执行，因此没有写入。'],
    ['zh', 'Append', '你拒绝了写入文件「周报.md」。这一步没有执行，因此没有写入。'],
    ['zh', 'Edit', '你拒绝了修改文件「周报.md」。这一步没有执行，因此没有修改。'],
    ['en', 'Write', 'You declined the request to write “周报.md”. That step did not run, so it wrote nothing.'],
    ['en', 'Edit', 'You declined the request to edit “周报.md”. That step did not run, so it changed nothing.'],
  ] as const)('%s %s: the receipt stands alone when the helper claims it is done', (locale, tool, conclusion) => {
    const result = settle([['f1', tool, '/outside/周报.md', 'declined']], `${M}{"status":"done"}\nSaved.`, locale);
    expect(result.data).toMatchObject({ conclusion });
    expect(result.data).not.toHaveProperty('conclusion', expect.stringContaining('/outside'));
  });

  it('names every declined file once and keeps a declined command next to it', () => {
    const files: Step[] = [
      ['w1', 'Write', '/outside/a.md', 'declined'], ['w2', 'Write', '/outside/a.md', 'declined'], ['w3', 'Write', '/outside/b.md', 'declined'],
    ];
    expect(settle(files, '', 'zh').data).toMatchObject({ conclusion: '你拒绝了写入文件「a.md」、「b.md」。这一步没有执行，因此没有写入。' });
    expect(settle([files[0], ['c1', 'Bash', 'touch x', 'declined']], '').data).toMatchObject({
      conclusion: 'You declined the request to write “a.md”. That step did not run, so it wrote nothing.\n'
        + 'You declined this command. It did not run, so no file was created by this step.',
    });
  });

  it.each([
    ['a declined read', [['r1', 'Read', '/outside/a.md', 'declined']]],
    ['a write that ran and failed', [['w1', 'Write', '/outside/a.md', 'failed']]],
    ['a declined library import', [['l1', 'library_add', '/outside/a.md', 'declined']]],
    ['a declined command', [['c1', 'Bash', 'touch /outside/a.md', 'declined']]],
    ['a write approved on the second card', [['w1', 'Write', '/outside/a.md', 'declined'], ['w2', 'Write', '/outside/a.md', 'ok']]],
    ['a retry that spells the same path differently', [['w1', 'Write', '/ws/notes/a.md', 'declined'], ['w2', 'Write', './notes/a.md', 'ok']]],
  ] as Array<[string, Step[]]>)('never says a file write was declined after %s', (_label, list) => {
    for (const status of ['done', 'partial', 'failed']) {
      expect(JSON.stringify(settle(list, `${M}{"status":"${status}"}\nWrap-up.`))).not.toContain('declined the request to');
    }
  });

  const SAVED_THEN_DECLINED: Step[] = [['w1', 'Write', '/outside/a.md', 'ok'], ['w2', 'Write', '/outside/b.md', 'declined']];
  it('keeps an earlier saved file and names the write declined after it', () => {
    expect(settle(SAVED_THEN_DECLINED, `${M}{"status":"partial","reason":"Reading was declined."}\nBoth files were saved.`)).toEqual({
      type: 'task_error', data: {
        error: 'This background task is only partly done: some steps did not work. Add what is missing and I can pick it up again. '
          + 'Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.',
        outcome: { status: 'partial', reason: 'You declined the request to write “b.md”' },
      },
    });
    expect(settle(SAVED_THEN_DECLINED, `${M}{"status":"partial","reason":"读取被拒绝"}\n两份都已保存。`, 'zh')).toEqual({
      type: 'task_error', data: {
        error: '这个后台任务只做完了一部分，还有几步没做成。补上缺少的内容后，可以让我接着做。已保存「a.md」。你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。',
        outcome: { status: 'partial', reason: '你拒绝了写入文件「b.md」' },
      },
    });
  });

  it('keeps the reason for another failure next to the declined file', () => {
    const result = settle([...SAVED_THEN_DECLINED, ['f1', 'WebFetch', '', 'failed']],
      `${M}{"status":"partial","reason":"the price page did not load"}\nI saved a.md.`);
    expect(result).toMatchObject({ type: 'task_error', data: {
      rawDetail: expect.stringContaining('I saved a.md.'), outcome: { reason: 'the price page did not load' },
    } });
    expect(result.data).toHaveProperty('error', 'This background task is only partly done: the price page did not load. '
      + 'Add what is missing and I can pick it up again. '
      + 'Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.');
    // Saving a.md does not put right a failed write to another file.
    expect(settle([['f1', 'Write', '/ws/c.md', 'failed'], ...SAVED_THEN_DECLINED], `${M}{"status":"partial","reason":"the disk is full"}`).data)
      .toMatchObject({ outcome: { reason: 'the disk is full' } });
  });

  describe('with an unrelated failure in the same task', () => {
    const DISK: Step = ['f1', 'Write', '/ws/c.md', 'failed'];
    const READ: Step = ['r1', 'Read', '/ws/report.md', 'ok'];
    const SAVED: Step = ['w1', 'Write', '/ws/a.md', 'ok'];
    const DECLINED: Step = ['w2', 'Write', '/outside/b.md', 'declined'];
    const FALSE_READ = { en: 'Reading was declined.', zh: '读取被拒绝。' };
    const partial = (reason: string, body = reason) => `${M}${JSON.stringify({ status: 'partial', reason })}\n${body}`;
    const RECEIPT = {
      en: 'You declined the request to write “b.md”. That step did not run, so it wrote nothing.',
      zh: '你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。',
    };

    it.each([
      ['en', [DISK], ' “c.md” could not be saved.'], ['zh', [DISK], '「c.md」保存失败。'],
      ['en', [], ''], ['zh', [], ''],
    ] as Array<['en' | 'zh', Step[], string]>)('%s cancelled, failed first %j: a finished read is never called declined', (locale, first, failure) => {
      const read = { en: ' Files read: “report.md”.', zh: '已读取「report.md」。' }[locale];
      expect(settle([...first, READ, DECLINED], partial(FALSE_READ[locale]), locale)).toEqual({ type: 'task_cancelled', data: {
        detail: { en: 'You declined this step, so the task was stopped.', zh: '你拒绝了这一步，任务已停止。' }[locale],
        conclusion: `${RECEIPT[locale]}${failure}${read}`,
      } });
    });

    it.each([
      ['en', [DISK], ' “c.md” could not be saved.', 'You declined the request to write “b.md”; “c.md” could not be saved'],
      ['zh', [DISK], '「c.md」保存失败。', '你拒绝了写入文件「b.md」，「c.md」保存失败'],
      ['en', [], '', 'You declined the request to write “b.md”'], ['zh', [], '', '你拒绝了写入文件「b.md」'],
    ] as Array<['en' | 'zh', Step[], string, string]>)('%s partly done, failed first %j: the error, reason and detail hold receipts only', (locale, first, failure, reason) => {
      const lead = {
        en: 'This background task is only partly done: some steps did not work. Add what is missing and I can pick it up again. Saved “a.md”. ',
        zh: '这个后台任务只做完了一部分，还有几步没做成。补上缺少的内容后，可以让我接着做。已保存「a.md」。',
      }[locale];
      expect(settle([...first, SAVED, DECLINED], partial(FALSE_READ[locale]), locale)).toEqual({ type: 'task_error', data: {
        error: `${lead}${RECEIPT[locale]}${failure}`, outcome: { status: 'partial', reason },
      } });
    });

    it.each([
      'Reading report.md was declined.', 'I was not allowed to read the report.', 'report.md is missing.', 'The report was unavailable.',
      'Both files were saved.', 'Everything went well.', 'There were no problems.', 'Nothing went wrong.', '没问题。', '没有出现错误。',
      'I could not load it.', 'The website did not respond.', '网站没有响应。', 'b.md was saved.', 'I saved a.md and b.md.', 'a.md was not saved.',
      'c.md was declined.', 'You declined a.md.', 'I saved a.md and d.md.', 'Here is what I found:',
      '读取 report.md 被拒绝。', '没有权限打开报告。', '两份都已保存。', 'b.md 已经写好。', 'a.md 没有写成。',
    ])('drops a sentence the receipts do not back, in any field: %s', (claim) => {
      for (const locale of ['en', 'zh'] as const) {
        for (const list of [[DISK, READ, DECLINED], [DISK, READ, SAVED, DECLINED]]) {
          for (const text of [partial(claim), `${M}${JSON.stringify({ status: 'failed', reason: claim, otherWork: claim })}`]) {
            expect(JSON.stringify(settle(list, text, locale))).not.toContain(claim.replace(/[.。:]$/, ''));
          }
        }
      }
    });

    // Words are not evidence. These name an action nobody asked for, claim an approval, deny a finished read, or hide the failure.
    it.each([
      'You declined to delete b.md.', 'With your approval, I saved b.md.', 'I deleted a.md.', 'b.md was approved.', 'You did not let me see it.',
      'The user said no.', 'I did not get to see the contents.', "I couldn't fetch it.", 'No step ran.', 'You did not answer.',
      'It all worked, no trouble.', 'The disk is not full.', 'The disk is full and no step ran.', 'c.md could not be saved because you said no.',
      'c.md failed and the first step never ran.', 'c.md was not needed.', 'c.md did not need saving.', 'The site timed out.',
      '你拒绝了删除 b.md。', '经你批准，我已保存 b.md。', '我删掉了 a.md。', '用户不让我看。', '没看到内容。', '你没有回复。', '任务没有开始。',
      '一切顺利，没有意外。', '磁盘没有问题。', 'c.md 没有写成，因为你没有回复。', 'c.md 不用保存。', '网站打不开。',
    ])('passes on nothing the receipts do not prove: %s', (claim) => {
      for (const locale of ['en', 'zh'] as const) {
        for (const list of [[DISK, READ, DECLINED], [DISK, SAVED, DECLINED], [READ, DECLINED], [SAVED, DECLINED]]) {
          for (const text of [partial(claim), `${M}${JSON.stringify({ status: 'failed', reason: claim, otherWork: claim })}`]) {
            const shown = JSON.stringify(settle(list, text, locale));
            expect(shown).not.toContain(claim.replace(/[.。]$/, ''));
            expect(shown.includes({ en: '“c.md” could not be saved', zh: '「c.md」保存失败' }[locale])).toBe(list[0] === DISK);
          }
        }
      }
    });

    it.each([
      ['The disk is full.', ['f1', 'Write', '/ws/c.md', 'noAccess'], '“c.md” could not be saved.'],
      ['The disk is full.', ['r0', 'Read', '/outside/x.md', 'declined'], 'You also declined the request to read “x.md”.'],
      ['The site timed out.', ['n1', 'WebFetch', '', 'failed'], '“Web fetch” did not work.'],
    ] as Array<[string, Step, string]>)('takes no cause that the receipt of the failed step does not show (%s %j)', (cause, step, receipt) => {
      const shown = JSON.stringify(settle([step, SAVED, DECLINED], partial(cause)));
      expect(shown).toContain(receipt);
      expect(shown).not.toContain(cause);
    });

    it('still names a failed file when the helper explains only one with a longer or the same name', () => {
      const longer: Step = ['f2', 'Write', '/ws/abc.md', 'failed'];
      expect(settle([DISK, longer, READ, DECLINED], partial('abc.md could not be saved.')).data).toHaveProperty('conclusion',
        `${RECEIPT.en} “c.md” could not be saved. Files read: “report.md”.\nabc.md could not be saved.`);
      const same: Step = ['f2', 'Write', '/other/c.md', 'failed'];
      expect(settle([DISK, same, READ, DECLINED], partial('c.md could not be saved.')).data).toHaveProperty('conclusion',
        `${RECEIPT.en} “…/ws/c.md”, “…/other/c.md” could not be saved. Files read: “report.md”.`);
    });

    it.each([
      ['en', 'Saved “a.md”. '], ['zh', '已保存「a.md」。'],
    ] as const)('%s: next to a step handed back to the user, other work is named from its receipts too', (locale, saved) => {
      const claim = { en: 'With your approval, I saved b.md.', zh: '经你批准，我已保存 b.md。' }[locale];
      const shown = JSON.stringify(resolveBackgroundRunTerminal({
        messages: steps([DISK, ['p0', 'mcp__cua-driver__click', '', 'failed'], SAVED, DECLINED, ['p1', 'mcp__cua-driver__click', '', 'handedBack']]),
        finalText: partial(claim), artifactCount: 1, workingDirectory: '/ws', locale,
      }));
      expect(shown).toContain(`${saved}${RECEIPT[locale]}`);
      expect(shown).toContain({ en: '“c.md” could not be saved.', zh: '「c.md」保存失败。' }[locale]);
      expect(shown).toContain('sensitiveStepReport');
      // Handing a later click back to the user does not put the failed one right.
      expect(shown).toMatch({ en: /“c\.md” could not be saved\. “[^”]+” did not work\./, zh: /「c\.md」保存失败。「[^」]+」失败。/ }[locale]);
      expect(shown).not.toContain(claim.slice(0, -1));
    });

    it.each([
      ['en', '“Calendar: create an event” did not work.', 'Also finished'], ['zh', '「日历：创建日程」失败。', '另外已完成'],
    ] as const)('%s: an action that was only recorded is not finished and puts nothing right', (locale, failure, finished) => {
      const recorded: Step = ['e2', 'calendar_create_event', '', 'recorded'];
      expect(JSON.stringify(settle([recorded, SAVED, DECLINED], partial(''), locale))).not.toContain(finished);
      const shown = JSON.stringify(settle([['e1', 'calendar_create_event', '', 'failed'], recorded, SAVED, DECLINED], partial(''), locale));
      expect(shown).toContain(failure);
      expect(shown).not.toContain(finished);
    });

    it.each([
      ['en', '“c.md” could not be saved.', 'Saved', '“Run command” did not work.'], ['zh', '「c.md」保存失败。', '已保存', '「运行命令」失败。'],
    ] as const)('%s: a step the user took over is not called saved, and a read-only probe still counts', (locale, failure, saved, command) => {
      const takenOver: Step = ['w3', 'Write', '/ws/c.md', 'doneByUser'];
      const claim = { en: 'c.md was saved.', zh: '已保存 c.md。' }[locale];
      expect(JSON.stringify(settle([takenOver, READ, DECLINED], partial(claim), locale))).not.toContain(saved);
      const shown = JSON.stringify(settle([DISK, takenOver, READ, DECLINED], partial(claim), locale));
      expect(shown).toContain(failure);
      expect(shown).not.toContain(claim.slice(0, -1));
      const failed: Step = ['c1', 'Bash', 'node -v', 'failed'];
      expect(JSON.stringify(settle([failed, DECLINED], partial(''), locale))).toContain(command);
      expect(JSON.stringify(settle([failed, ['c2', 'Bash', 'command -v node', 'probed'], DECLINED], partial(''), locale))).not.toContain(command);
    });

    it.each([
      ['en', 'You also declined the request to read “x.md”.', 'You also declined “Run command”.'],
      ['zh', '你还拒绝了读取「x.md」。', '你还拒绝了「运行命令」。'],
    ] as const)('%s: a decline stays named until that same step went through after all', (locale, deniedRead, deniedCommand) => {
      const read: Step = ['r0', 'Read', '/outside/x.md', 'declined'];
      const command: Step = ['c0', 'Bash', 'touch x', 'declined'];
      const shown = (list: Step[]) => JSON.stringify(settle([...list, DECLINED], partial(''), locale));
      for (const tool of ['Write', 'Append', 'Edit']) expect(shown([read, ['w0', tool, '/outside/x.md', 'ok']])).toContain(deniedRead);
      expect(shown([read, ['r2', 'Read', '/outside/x.md', 'ok']])).not.toContain(deniedRead);
      expect(shown([command, ['c2', 'Bash', 'ls', 'ok']])).toContain(deniedCommand);
      expect(shown([command, ['c2', 'Bash', 'touch x', 'ok']])).not.toContain(deniedCommand);
    });

    it('joins a declined write, a declined edit and a failure into one reason', () => {
      expect(settle([DISK, SAVED, DECLINED, ['e1', 'Edit', '/outside/d.md', 'declined']], partial('')).data).toHaveProperty('outcome.reason',
        'You declined the request to write “b.md”; You declined the request to edit “d.md”; “c.md” could not be saved');
    });

    it.each([
      ['en', 'c.md could not be written because the disk is full.', ''], ['zh', 'c.md 没有写成，磁盘满了。', ''],
      ['en', 'The disk is full.', ' “c.md” could not be saved.'], ['zh', '磁盘满了。', '「c.md」保存失败。'],
    ] as const)('%s: keeps the cause of the failure and drops the false sentence around it (%s)', (locale, cause, failure) => {
      const gap = locale === 'en' ? ' ' : '';
      expect(settle([DISK, DECLINED], partial(cause, `${FALSE_READ[locale]}${gap}${cause}`), locale).data)
        .toHaveProperty('conclusion', `${RECEIPT[locale]}${failure}\n${cause}`);
      expect(settle([DISK, SAVED, DECLINED], partial(cause, `${FALSE_READ[locale]}${gap}${cause}`), locale).data).toMatchObject({
        error: expect.stringContaining(cause.replace(/[.。]$/, '')), outcome: { reason: cause }, rawDetail: `${cause}\n\n${cause}`,
      });
    });

    // The run appends its own checklist of requested files to the last message. A real run showed that line as the explanation.
    it.each([
      ['en', 'not verified', ' “c.md” could not be saved. Files read: “report.md”.'], ['zh', '未核实', '「c.md」保存失败。已读取「report.md」。'],
    ] as const)('%s: a checklist line is no explanation, so the failed file is still named (%s)', (locale, label, rest) => {
      const checklist = `${FALSE_READ[locale]}\n\n- c.md · ${label}\n- /outside/b.md · ${label}\n- [a.md](!open:a.md)`;
      expect(settle([DISK, READ, DECLINED], partial(FALSE_READ[locale], checklist), locale).data).toHaveProperty('conclusion', `${RECEIPT[locale]}${rest}`);
      expect(settle([DISK, SAVED, DECLINED], partial(FALSE_READ[locale], checklist), locale).data).not.toHaveProperty('rawDetail');
    });

    it.each([
      ['en', 'The site timed out.', 'This background task is only partly done: The site timed out.'],
      ['zh', '网站没有响应。', '这个后台任务只做完了一部分：网站没有响应。'],
    ] as const)('%s: keeps the cause of a web step that failed', (locale, cause, lead) => {
      const result = settle([['n1', 'WebFetch', '', 'slowSite'], SAVED, DECLINED], partial(cause), locale);
      expect(result.data).toMatchObject({ error: expect.stringContaining(lead), outcome: { reason: cause }, rawDetail: `${cause}\n\n${cause}` });
      expect(result.data).toHaveProperty('error', expect.stringMatching(new RegExp(`${RECEIPT[locale].replace(/[.]/g, '\\.')}$`)));
    });

    it.each([
      ['en', ' You also declined the request to read “x.md”.'], ['zh', '你还拒绝了读取「x.md」。'],
    ] as const)('%s: a read that was declined is named from its receipt, even after another file was read', (locale, denied) => {
      const list: Step[] = [['r0', 'Read', '/outside/x.md', 'declined'], READ, DECLINED];
      const read = { en: ' Files read: “report.md”.', zh: '已读取「report.md」。' }[locale];
      expect(settle(list, partial(FALSE_READ[locale]), locale).data).toHaveProperty('conclusion', `${RECEIPT[locale]}${denied}${read}`);
    });

    it.each([
      ['en', ' “Web fetch” did not work. You also declined “Run command”.'], ['zh', '「网页抓取」失败。你还拒绝了「运行命令」。'],
    ] as const)('%s: names other failed and declined steps by their user-facing names', (locale, steps) => {
      const list: Step[] = [['n1', 'WebFetch', '', 'failed'], ['c1', 'Bash', 'touch x', 'declined'], SAVED, DECLINED];
      for (const text of [partial(FALSE_READ[locale]), 'Done.']) {
        expect(JSON.stringify(settle(list, text, locale))).toContain(`${RECEIPT[locale]}${steps}`);
      }
    });

    it.each([
      ['en', ' “c.md” could not be saved.', 'Saved “a.md”. '], ['zh', '「c.md」保存失败。', '已保存「a.md」。'],
    ] as const)('%s: a host verdict keeps its own sentence and the details hold the receipts', (locale, failure, saved) => {
      const list: Step[] = [SAVED, DECLINED, ['t1', 'Write', '/ws/c.md', 'timeout']];
      const expected = { type: 'task_error', data: { verdict: 'approval_timeout', rawDetail: `${saved}${RECEIPT[locale]}${failure}` } };
      const texts = [partial(FALSE_READ[locale]), FALSE_READ[locale]];
      for (const text of texts) {
        const result = settle(list, text, locale);
        expect(result).toMatchObject(expected);
        expect(JSON.stringify(result)).not.toContain(FALSE_READ[locale].slice(0, -1));
      }
    });

    it('does not count an attempt on the declined file itself, or one put right later, as another failure', () => {
      const probe: Step[] = [['r0', 'Read', '/outside/b.md', 'failed'], ['w0', 'Write', '/outside/b.md', 'failed'], DECLINED];
      expect(settle(probe, partial('The disk is full.')).data).toHaveProperty('conclusion', RECEIPT.en);
      expect(settle([DISK, ['f2', 'Write', '/ws/c.md', 'ok'], DECLINED], partial('The disk is full.')).data).toMatchObject({
        error: expect.stringMatching(/^(?!.*disk is full).*Saved “c\.md”\. You declined[^.]*“b\.md”\. That step did not run, so it wrote nothing\.$/),
      });
      expect(settle([SAVED, ['e1', 'Edit', '/ws/a.md', 'failed'], DECLINED], '').data).toHaveProperty('conclusion',
        `Saved “a.md”.\n\n${RECEIPT.en} “a.md” could not be edited.`);
    });
  });

  it.each([
    ['en', `${M}{"status":"done","reason":"Both files were saved."}\nBoth files were saved.`],
    ['en', 'Both files were saved.'],
    ['zh', `${M}{"status":"done","reason":"两份都已保存。"}\n两份都已保存。`],
    ['zh', '两份都已保存。'],
  ] as const)('%s: a claim that everything was saved gives way to the receipts (%s)', (locale, finalText) => {
    for (const artifactCount of [0, 1]) {
      const result = settle(SAVED_THEN_DECLINED, finalText, locale, artifactCount);
      expect(result.type).toBe('task_completed');
      expect(result.data).toHaveProperty('conclusion', locale === 'en'
        ? 'Saved “a.md”.\n\nYou declined the request to write “b.md”. That step did not run, so it wrote nothing.'
        : '已保存「a.md」。\n\n你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。');
      expect(JSON.stringify(result)).not.toMatch(/Both files|两份都/);
    }
  });

  it('leaves a genuine success and its account alone', () => {
    const list: Step[] = [['w1', 'Write', '/outside/a.md', 'ok'], ['w2', 'Write', '/outside/b.md', 'ok']];
    expect(settle(list, `${M}{"status":"done"}\nBoth files were saved.`)).toEqual({
      type: 'task_completed', data: { conclusion: 'Both files were saved.', outcome: { status: 'done' } },
    });
  });

  it.each([
    ['/ws/summary.md', '…/ws/summary.md', '/outside/summary.md', '…/outside/summary.md'],
    ['summary.md', '…/ws/summary.md', '/outside/summary.md', '…/outside/summary.md'],
    ['/ws/reports/summary.md', '…/ws/reports/summary.md', '/outside/reports/summary.md', '…/outside/reports/summary.md'],
    ['/ws/reports/summary.md', '…/ws/reports/summary.md', '~/reports/summary.md', '~/reports/summary.md'],
  ])('tells %s, shown as %s, apart from %s, shown as %s', (saved, savedName, declined, declinedName) => {
    const list: Step[] = [['w1', 'Write', declined, 'declined'], ['w2', 'Write', saved, 'ok']];
    expect(settle(list, 'Saved.').data).toHaveProperty('conclusion',
      `Saved “${savedName}”.\n\nYou declined the request to write “${declinedName}”. That step did not run, so it wrote nothing.`);
  });

  it.each([`${M}{"status":"done"}\n`, ''])('names other finished work itself instead of passing on a false claim (%s)', (marker) => {
    const list: Step[] = [...SAVED_THEN_DECLINED, ['e1', 'calendar_create_event', '', 'ok'], ['d1', 'request_directory', '', 'ok']];
    expect(settle(list, `${marker}Both files were saved.`).data).toHaveProperty('conclusion',
      'Saved “a.md”. Also finished “Calendar: create an event”.\n\nYou declined the request to write “b.md”. That step did not run, so it wrote nothing.');
    expect(settle(list, `${marker}两份都已保存。`, 'zh').data).toHaveProperty('conclusion',
      '已保存「a.md」。另外已完成「日历：创建日程」。\n\n你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。');
  });
});
