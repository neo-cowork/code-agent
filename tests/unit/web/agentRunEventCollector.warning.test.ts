import { describe, expect, it, vi } from 'vitest';
import { HostReasonCode } from '../../../src/shared/contract';
import { AgentRunEventCollector } from '../../../src/web/routes/agentRunEventCollector';

const settings = vi.hoisted(() => ({ ui: { language: 'zh' } }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => settings }),
}));

const imageError = '0/1 saved\nper_request [{"index":1,"status":"failed","error":"Minimal abstract background …"}]';

function setup(language: 'zh' | 'en') {
  settings.ui.language = language;
  const emit = vi.fn<ConstructorParameters<typeof AgentRunEventCollector>[0]['emitToolWarning']>();
  const collector = new AgentRunEventCollector({ sessionId: 'session', emitToolWarning: emit });
  function run(name: string, error?: string) {
    const id = String(collector.assistantToolCalls.length);
    collector.observe({ type: 'tool_call_start', data: { id, name, arguments: {} } }, true);
    collector.observe({ type: 'tool_call_end', data: { toolCallId: id, success: !error, error } }, true);
  }
  return { collector, emit, run };
}

describe('foreground tool failure warnings', () => {
  it.each([
    ['zh', '「生成图片」连续 2 次没有成功。可以让我重试，或换个说法再试。'],
    ['en', '"Generate an image" failed 2 times in a row. You can ask me to retry, or rephrase the request.'],
  ] as const)('keeps prompt details out of the %s warning', (locale, message) => {
    const { collector, emit, run } = setup(locale);
    run('image_generate', imageError);
    expect(emit).not.toHaveBeenCalled();
    run('image_generate', imageError);
    expect(emit).toHaveBeenCalledTimes(1);
    const warning = emit.mock.calls[0][0];
    expect(warning.message).not.toMatch(/per_request|[{}]|Minimal abstract background/);
    expect(warning).toEqual({
      code: 'tool_failure_streak', toolName: 'image_generate', count: 2,
      level: 'warning', sessionId: 'session', message, toolCallId: '1',
    });
    expect(collector.assistantToolCalls[1].result?.error).toBe(imageError);
  });

  it.each([
    ['Bash', '运行命令', 'Command failed with exit code 1: sandbox denied'],
    ['Write', '写入文件', 'EACCES: permission denied, open private.txt'],
  ])('keeps %s diagnostics in the expanded result', (name, label, error) => {
    const { collector, emit, run } = setup('zh');
    run(name, error);
    run(name, error);
    expect(emit).toHaveBeenCalledTimes(1);
    const warning = emit.mock.calls[0][0];
    expect(warning.message).not.toContain(error);
    expect(warning.message).toContain(label);
    expect(collector.assistantToolCalls[1].result?.error).toBe(error);
  });

  it.each([
    {
      language: 'en',
      second: '2 actions failed in a row. The latest was "Run command". You can ask me to retry, or rephrase the request.',
      third: '3 actions failed in a row. The latest was "Action". You can ask me to retry, or rephrase the request.',
      afterReset: '"Write file" failed 2 times in a row. You can ask me to retry, or rephrase the request.',
    },
    {
      language: 'zh',
      second: '连续 2 次操作没有成功，最近一次是「运行命令」。可以让我重试，或换个说法再试。',
      third: '连续 3 次操作没有成功，最近一次是「操作」。可以让我重试，或换个说法再试。',
      afterReset: '「写入文件」连续 2 次没有成功。可以让我重试，或换个说法再试。',
    },
  ] as const)('distinguishes the latest action from a mixed streak in $language', ({
    language, second, third, afterReset,
  }) => {
    const { emit, run } = setup(language);
    run('Write', 'denied');
    run('Bash', 'failed');
    run('unknown_tool', 'failed');
    expect(emit.mock.calls[0][0]).toMatchObject({ toolName: 'Bash', count: 2, message: second });
    expect(emit.mock.calls[1][0]).toMatchObject({ toolName: 'unknown_tool', count: 3, message: third });
    run('Read');
    run('Write', 'denied');
    expect(emit).toHaveBeenCalledTimes(2);
    run('Write', 'denied');
    expect(emit.mock.calls[2][0]).toMatchObject({ toolName: 'Write', count: 2, message: afterReset, toolCallId: '5' });
  });

  it('forwards toolCallId, requestId and USER_DENIED reason on user permission denial without leaking stale approval state to later real failures (M4)', () => {
    settings.ui.language = 'zh';
    const emit = vi.fn<ConstructorParameters<typeof AgentRunEventCollector>[0]['emitToolWarning']>();
    const collector = new AgentRunEventCollector({ sessionId: 's1', emitToolWarning: emit });

    // Call 1: real failure
    collector.observe({ type: 'tool_call_start', data: { id: 'tc-1', name: 'image_generate', arguments: {} } }, true);
    collector.observe({ type: 'tool_call_end', data: { toolCallId: 'tc-1', success: false, error: 'HTTP 502' } }, true);

    // Call 2: user denies permission request
    collector.observe({ type: 'tool_call_start', data: { id: 'tc-2', name: 'image_generate', arguments: {} } }, true);
    collector.observe({
      type: 'permission_request',
      data: {
        id: 'perm-deny-2',
        sessionId: 's1',
        tool: 'image_generate',
        type: 'command',
        details: {},
        timestamp: 1_700_000_000_000,
      },
    }, true);
    collector.observe({
      type: 'permission_request',
      data: {
        id: 'perm-deny-2',
        sessionId: 's1',
        tool: 'image_generate',
        type: 'command',
        details: {},
        timestamp: 1_700_000_000_000,
        resolved: true,
        decision: 'deny',
      },
    }, true);
    collector.observe({
      type: 'tool_call_end',
      data: {
        toolCallId: 'tc-2',
        success: false,
        error: 'Permission denied by user',
        metadata: {
          denialSource: 'user',
          hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'denied' },
        },
      },
    }, true);

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({
      code: 'tool_failure_streak',
      sessionId: 's1',
      toolName: 'image_generate',
      count: 2,
      toolCallId: 'tc-2',
      requestId: 'perm-deny-2',
      reason: 'USER_DENIED',
    });

    // Call 3: later real failure without permission prompt must NOT inherit perm-deny-2 or USER_DENIED
    collector.observe({ type: 'tool_call_start', data: { id: 'tc-3', name: 'image_generate', arguments: {} } }, true);
    collector.observe({
      type: 'tool_call_end',
      data: {
        toolCallId: 'tc-3',
        success: false,
        error: 'upstream timeout',
        metadata: { failureCode: 'TOOL_TIMEOUT' },
      },
    }, true);

    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0]).toMatchObject({
      code: 'tool_failure_streak',
      sessionId: 's1',
      toolName: 'image_generate',
      count: 3,
      toolCallId: 'tc-3',
      reason: 'TOOL_TIMEOUT',
    });
    expect(emit.mock.calls[1][0].requestId).toBeUndefined();
  });
});
