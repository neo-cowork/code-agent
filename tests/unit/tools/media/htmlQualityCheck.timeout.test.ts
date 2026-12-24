import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const openArtifactPageMock = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/host/agent/runtime/browser/artifactPage', () => ({
  openArtifactPage: (...args: unknown[]) => openArtifactPageMock(...args),
}));

import { inspectHtmlQuality } from '../../../../src/host/tools/media/htmlQualityCheck';

const workRoot = path.join(os.tmpdir(), `html-quality-timeout-${process.pid}-${Date.now()}`);

afterEach(() => {
  openArtifactPageMock.mockReset();
  if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
});

describe('inspectHtmlQuality host deadline guard (M3)', () => {
  it('enforces host deadline when viewport page.evaluate hangs and closes browser session', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'hang.html');
    writeFileSync(file, '<!doctype html><html><body><h1>Hi</h1></body></html>');

    const closeMock = vi.fn(async () => undefined);
    openArtifactPageMock.mockResolvedValue({
      ok: true,
      session: {
        launchChecks: [],
        close: closeMock,
        page: {
          on: vi.fn(),
          setViewportSize: vi.fn(async () => undefined),
          goto: vi.fn(async () => undefined),
          waitForTimeout: vi.fn(async () => undefined),
          evaluate: vi.fn(() => new Promise(() => undefined)),
        },
      },
    });

    const started = Date.now();
    const res = await inspectHtmlQuality(file, { timeoutMs: 120 });
    const elapsed = Date.now() - started;

    expect(res.browserChecked).toBe(false);
    expect(res.skippedReason).toMatch(/timed out|deadline/i);
    expect(elapsed).toBeLessThan(2000);
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('enforces host deadline when game runtime page.evaluate hangs and closes browser session', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'game-hang.html');
    writeFileSync(file, '<!doctype html><html><body><canvas id="c"></canvas><script>window.__GAME_TEST__ = {};</script></body></html>');

    const closeMock = vi.fn(async () => undefined);
    let evalCount = 0;
    openArtifactPageMock.mockResolvedValue({
      ok: true,
      session: {
        launchChecks: [],
        close: closeMock,
        page: {
          on: vi.fn(),
          setViewportSize: vi.fn(async () => undefined),
          goto: vi.fn(async () => undefined),
          waitForTimeout: vi.fn(async () => undefined),
          evaluate: vi.fn(() => {
            evalCount += 1;
            if (evalCount <= 2) {
              return Promise.resolve({
                vw: 1280,
                vh: 720,
                scrollW: 1280,
                horizontalOverflow: false,
                bodyTextLen: 10,
                hasCanvasOrSvg: true,
                orphanHeadings: [],
                unitSplits: [],
                overlaps: [],
              });
            }
            return new Promise(() => undefined);
          }),
        },
      },
    });

    const started = Date.now();
    const res = await inspectHtmlQuality(file, { timeoutMs: 180 });
    const elapsed = Date.now() - started;

    expect(evalCount).toBe(3);
    expect(res.browserChecked).toBe(false);
    expect(res.skippedReason).toMatch(/evaluate:game|deadline|timed out/i);
    expect(elapsed).toBeLessThan(2000);
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('bounds openArtifactPage launch delay under 50ms total budget and closes late-resolved session', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'slow-launch.html');
    writeFileSync(file, '<!doctype html><html><body><h1>Hi</h1></body></html>');

    const closeMock = vi.fn(async () => undefined);
    let resolveLateLaunch!: (val: unknown) => void;
    openArtifactPageMock.mockImplementation(
      () => new Promise((resolve) => {
        resolveLateLaunch = resolve;
      }),
    );

    const started = Date.now();
    const res = await inspectHtmlQuality(file, { timeoutMs: 50 });
    const elapsed = Date.now() - started;

    expect(res.browserChecked).toBe(false);
    expect(res.skippedReason).toMatch(/openArtifactPage|timed out|deadline/i);
    expect(elapsed).toBeLessThan(180);

    // Late-resolved session must still be closed to avoid leaking browser/launch slot
    resolveLateLaunch({
      ok: true,
      session: {
        launchChecks: [],
        close: closeMock,
        page: {
          on: vi.fn(),
          setViewportSize: vi.fn(async () => undefined),
          goto: vi.fn(async () => undefined),
          waitForTimeout: vi.fn(async () => undefined),
          evaluate: vi.fn(async () => ({})),
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('bounds hanging session.close under 50ms total budget', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'hang-close.html');
    writeFileSync(file, '<!doctype html><html><body><h1>Hi</h1></body></html>');

    const closeMock = vi.fn(() => new Promise<void>(() => undefined));
    openArtifactPageMock.mockResolvedValue({
      ok: true,
      session: {
        launchChecks: [],
        close: closeMock,
        page: {
          on: vi.fn(),
          setViewportSize: vi.fn(async () => undefined),
          goto: vi.fn(async () => undefined),
          waitForTimeout: vi.fn(async () => undefined),
          evaluate: vi.fn(() => new Promise(() => undefined)),
        },
      },
    });

    const started = Date.now();
    const res = await inspectHtmlQuality(file, { timeoutMs: 50 });
    const elapsed = Date.now() - started;

    expect(res.browserChecked).toBe(false);
    expect(res.skippedReason).toMatch(/timed out|deadline/i);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(180);
  });
});
