import { describe, expect, it, vi } from 'vitest';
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
      level: 'warning', sessionId: 'session', message,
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

  it('counts across calls, uses the current label and resets on success', () => {
    const { emit, run } = setup('en');
    run('Write', 'denied');
    run('Bash', 'failed');
    run('unknown_tool', 'failed');
    expect(emit.mock.calls[0][0].message).toContain('"Run command" failed 2 times');
    expect(emit.mock.calls[1][0].message).toContain('"Action" failed 3 times');
    run('Read');
    run('Write', 'denied');
    expect(emit).toHaveBeenCalledTimes(2);
  });
});
