// ============================================================================
// 无渲染进程时 validate_html_in_app 必须立刻失败，不能等到超时
// ============================================================================
// 无头跑法（评测 CLI / 脚本）里没人收 IN_APP_VALIDATION_REQUEST，旧行为是干等
// DEFAULT_IN_APP_VALIDATION_TIMEOUT_MS（30s）——那 30s 会被算进题的时间预算，
// 把「环境缺渲染进程」混进能力评测。
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';

const visualSmokeMock = vi.hoisted(() => ({
  run: vi.fn(async () => ({ attempted: false, skipped: true, passed: true, failures: [], checks: ['browser visual smoke skipped: no browser'] })),
}));
vi.mock('../../../src/host/agent/runtime/browser/visualSmoke', () => ({
  runBrowserVisualSmoke: visualSmokeMock.run,
}));
import {
  IN_APP_VALIDATION_UNAVAILABLE,
  getPendingInAppValidationCount,
  handleInAppValidationResult,
  runInAppValidation,
} from '../../../src/host/services/inAppValidationService';
import { onRendererPush } from '../../../src/host/platform/windowBridge';
import { executeValidateHtmlInApp } from '../../../src/host/plugins/builtin/browserControl/validateHtmlInApp';

const STEPS = [{ action: { type: 'click-selector' as const, selector: '#b' } }];
const HTML = '<html><body><button id="b">go</button></body></html>';

const disposers: Array<() => void> = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
});

describe('runInAppValidation without a renderer', () => {
  it('立刻 reject，不等超时，错误文案固定', async () => {
    const started = Date.now();
    // 超时给 30s：真等下去这条断言会跑满 30s，快速失败才可能在 1s 内回来
    await expect(runInAppValidation(HTML, STEPS, 30_000)).rejects.toThrow(IN_APP_VALIDATION_UNAVAILABLE);
    expect(Date.now() - started).toBeLessThan(1000);
    // 没进 pending 表 ⇒ 没留下会在 30s 后触发的定时器
    expect(getPendingInAppValidationCount()).toBe(0);
  });

  it('工具壳把它归成 PANEL_UNAVAILABLE（无头浏览器也起不来时），与「验证跑了但没过」区分开', async () => {
    const result = await executeValidateHtmlInApp(
      { html: HTML, steps: STEPS },
      { sessionId: 'test', abortSignal: new AbortController().signal } as never,
      (async () => ({ allow: true })) as never,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('PANEL_UNAVAILABLE');
    expect(result.error).toBe(IN_APP_VALIDATION_UNAVAILABLE);
  });

  it('有渲染进程在收时不快速失败——照常等回传', async () => {
    // 反证：快速失败不是「永远失败」。挂上一个订阅者（SSE 层就是这么订的）之后，
    // 请求必须真的发出去并挂起，等 handleInAppValidationResult 交付。
    const seen: Array<{ requestId: string }> = [];
    disposers.push(onRendererPush((_channel, data) => { seen.push(data as { requestId: string }); }));

    const pending = runInAppValidation(HTML, STEPS, 30_000);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(getPendingInAppValidationCount()).toBe(1);

    handleInAppValidationResult({
      requestId: seen[0].requestId,
      results: [{
        action: STEPS[0].action, label: 'click', passed: true,
        checks: ['clicked'], failures: [], durationMs: 1,
      }],
    } as never);

    await expect(pending).resolves.toHaveLength(1);
    expect(getPendingInAppValidationCount()).toBe(0);
  });

  it('没有界面但无头浏览器可用时，用无头浏览器跑同一套步骤并回报结果', async () => {
    visualSmokeMock.run.mockResolvedValueOnce({
      attempted: true,
      passed: true,
      failures: [],
      checks: [],
      diagnostics: {
        interactions: [{
          action: STEPS[0].action, label: 'click', viewport: 'desktop', passed: true,
          checks: ['clicked #b'], failures: [], durationMs: 3,
        }],
      },
    } as never);

    const result = await executeValidateHtmlInApp(
      { html: HTML, steps: STEPS },
      { sessionId: 'test', abortSignal: new AbortController().signal } as never,
      (async () => ({ allow: true })) as never,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output).toContain('headless browser validation passed: 1/1 steps');
    const [filePath, options] = visualSmokeMock.run.mock.calls.at(-1) as unknown as [string, { interactions: unknown; allowComputerUseFallback: boolean }];
    expect(filePath).toMatch(/index\.html$/);
    expect(options.interactions).toEqual(STEPS);
    expect(options.allowComputerUseFallback).toBe(false);
  });

  it('caps repeated passing validations on the same unchanged file and resets after an edit', async () => {
    const { mkdtempSync, writeFileSync, rmSync, utimesSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'validate-budget-'));
    try {
      const htmlFile = path.join(dir, 'page.html');
      writeFileSync(htmlFile, '<html><body><button id="a">A</button><button id="b">B</button></body></html>');
      const canUseTool = vi.fn(async () => ({ allow: true }));
      const ctx = {
        sessionId: 'budget-session',
        runId: 'budget-run-1',
        workspace: dir,
        workingDir: dir,
        abortSignal: new AbortController().signal,
      } as never;

      for (let i = 1; i <= 3; i += 1) {
        visualSmokeMock.run.mockResolvedValueOnce({
          attempted: true,
          passed: true,
          failures: [],
          checks: [],
          diagnostics: {
            interactions: [{
              action: { type: 'wait', ms: i * 10 }, label: `step-${i}`, viewport: 'desktop', passed: true,
              checks: ['ok'], failures: [], durationMs: 2,
            }],
          },
        } as never);
        const res = await executeValidateHtmlInApp(
          { htmlPath: htmlFile, steps: [{ action: { type: 'wait', ms: i * 10 } }] },
          ctx,
          canUseTool as never,
        );
        expect(res.ok).toBe(true);
      }
      expect(canUseTool).toHaveBeenCalledTimes(3);

      // 4th call on the same unmodified file must short-circuit BEFORE asking for approval.
      const blocked = await executeValidateHtmlInApp(
        { htmlPath: htmlFile, steps: [{ action: { type: 'wait', ms: 40 } }] },
        ctx,
        canUseTool as never,
      );
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.code).toBe('VALIDATION_BUDGET_REACHED');
      expect(canUseTool).toHaveBeenCalledTimes(3);

      // Editing the file changes mtime/size and resets the cap.
      writeFileSync(htmlFile, '<html><body><button id="a">A2</button><button id="b">B2</button></body></html>');
      const future = new Date(Date.now() + 5000);
      utimesSync(htmlFile, future, future);
      visualSmokeMock.run.mockResolvedValueOnce({
        attempted: true,
        passed: true,
        failures: [],
        checks: [],
        diagnostics: {
          interactions: [{
            action: { type: 'wait', ms: 50 }, label: 'after-edit', viewport: 'desktop', passed: true,
            checks: ['ok'], failures: [], durationMs: 2,
          }],
        },
      } as never);
      const afterEdit = await executeValidateHtmlInApp(
        { htmlPath: htmlFile, steps: [{ action: { type: 'wait', ms: 50 } }] },
        ctx,
        canUseTool as never,
      );
      expect(afterEdit.ok).toBe(true);
      expect(canUseTool).toHaveBeenCalledTimes(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
