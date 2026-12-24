import './smokeHostBundle';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  hasGameCanvasAspectRatioMismatch,
  isPrimaryGameCanvasUndersizedForViewport,
  runBrowserVisualSmoke,
} from '../../../../../src/host/agent/runtime/browser/visualSmoke';
import type { BrowserVisualSmokeOptions } from '../../../../../src/host/agent/runtime/browser/types';

async function writeTempHtml(content: string, fileName: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'code-agent-visual-smoke-'));
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, content, 'utf-8');
  return filePath;
}

// 任务书 Background 的 worked example：400x400、不透明黑底、20px 亮色格子、
// 格间 1px 缝隙（fillRect(i*20+1, j*20+1, 19, 19)）。缝隙列是 x ≡ 0 (mod 20)
// 的黑底像素；旧 ≤10x10 单像素探针的样本 x=20,60,…,380 与中心 x=200 恰好全落
// 在缝隙上，把正确画出的棋盘格误判成"canvas 全空"并送进 repair 循环。
// max-width:100% 让 mobile(390px) 视口里 canvas 等比缩放，避免无关的横向溢出误报。
const GAP_GRID_GAME = `
  <!doctype html>
  <html>
  <head>
    <style>
      html, body { margin: 0; padding: 0; }
      canvas { display: block; max-width: 100%; height: auto; }
    </style>
  </head>
  <body>
    <canvas id="game" width="400" height="400"></canvas>
    <script>
      const canvas = document.getElementById('game');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 400, 400);
      ctx.fillStyle = '#f40';
      for (let i = 0; i < 20; i += 1) {
        for (let j = 0; j < 20; j += 1) {
          ctx.fillRect(i * 20 + 1, j * 20 + 1, 19, 19);
        }
      }
    </script>
  </body>
  </html>
`;

// 反向对照：整幅不透明纯黑的 canvas 同样没有任何"非空渲染内容"，
// 彩色判定（alpha > 8 且 r+g+b > 28）修前后都必须继续判空。
const OPAQUE_BLANK_CANVAS_GAME = `
  <!doctype html>
  <html>
  <head>
    <style>
      html, body { margin: 0; padding: 0; }
      canvas { display: block; max-width: 100%; height: auto; }
    </style>
  </head>
  <body>
    <canvas id="game" width="400" height="400"></canvas>
    <script>
      const canvas = document.getElementById('game');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 400, 400);
    </script>
  </body>
  </html>
`;

const NONBLANK_MIN_STEP = {
  label: 'nonblank-min',
  action: { type: 'wait', ms: 50 },
  expect: { nonblankCanvasMin: 1 },
} as const;

describe('browser visual smoke layout heuristics', () => {
  it('flags fixed small game canvases on wide desktop previews', () => {
    expect(isPrimaryGameCanvasUndersizedForViewport([
      { width: 800, height: 600, visibleRatio: 1 },
    ], { width: 1920, height: 1080 })).toBe(true);
  });

  it('accepts canvases that use either wide or tall preview space', () => {
    expect(isPrimaryGameCanvasUndersizedForViewport([
      { width: 1500, height: 844, visibleRatio: 1 },
    ], { width: 1920, height: 1080 })).toBe(false);

    expect(isPrimaryGameCanvasUndersizedForViewport([
      { width: 640, height: 940, visibleRatio: 1 },
    ], { width: 1920, height: 1080 })).toBe(false);
  });

  it('flags game canvases whose rendered aspect ratio distorts the internal buffer', () => {
    expect(hasGameCanvasAspectRatioMismatch([
      { width: 484, height: 363, visibleRatio: 1, internalWidth: 480, internalHeight: 640 },
    ])).toBe(true);

    expect(hasGameCanvasAspectRatioMismatch([
      { width: 960, height: 540, visibleRatio: 1, internalWidth: 1920, internalHeight: 1080 },
    ])).toBe(false);
  });
});

describe('runBrowserVisualSmoke canvas pixel sampling', () => {
  // 并发真浏览器测试共用本机 Chrome 启动链：findAvailablePort 存在 TOCTOU 竞态
  // （bind port 0 → close → Chrome 稍后才 bind），多个 vitest worker 并行起 Chrome
  // 时可能拿到同一个 CDP 端口，waitForCdpEndpoint 在自家 Chrome 的退出被检测到之前
  // 就可能连上对方的实例，随后采样读到别的测试的页面 → 假红/假绿（负载高时约 1/6
  // 概率，调查见证据档 flake 节）。生产根因（src/host/services/infra/browserProvider.ts
  // 的 findAvailablePort）超出本单范围，测试侧用有限重试兜底：真回归（采样退化）
  // 每次尝试都同样红，重试不会掩盖。
  async function runVisualSmokeUntil(
    filePath: string,
    options: BrowserVisualSmokeOptions,
    expect: (smoke: Awaited<ReturnType<typeof runBrowserVisualSmoke>>) => boolean,
  ): Promise<Awaited<ReturnType<typeof runBrowserVisualSmoke>>> {
    let smoke: Awaited<ReturnType<typeof runBrowserVisualSmoke>> | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      smoke = await runBrowserVisualSmoke(filePath, options);
      if (smoke.skipped || expect(smoke)) return smoke;
    }
    return smoke!;
  }

  it('waits for late paint on initial load and after a key press', async () => {
    const filePath = await writeTempHtml(`
      <!doctype html>
      <canvas width="240" height="180"></canvas>
      <script>
        const ctx = document.querySelector('canvas').getContext('2d');
        function paint() {
          ctx.fillStyle = 'orange';
          ctx.fillRect(0, 0, 240, 180);
        }
        setTimeout(paint, 900);
        document.addEventListener('keydown', () => {
          ctx.clearRect(0, 0, 240, 180);
          setTimeout(paint, 600);
        });
      </script>
    `, 'late-paint.html');

    const smoke = await runBrowserVisualSmoke(filePath, {
      timeoutMs: 15000,
      allowComputerUseFallback: false,
      interactions: [{ action: { type: 'press', key: 'Space' }, expect: { nonblankCanvasMin: 1 } }],
    });

    expect(smoke.attempted).toBe(true);
    expect(smoke.passed, JSON.stringify(smoke.failures)).toBe(true);
    expect(smoke.diagnostics?.viewports?.map(view => view.nonblankCanvasCount)).toEqual([1, 1, 1]);
    expect(smoke.diagnostics?.interactions?.map(step => step.passed)).toEqual([true, true]);
  });

  it('does not judge a 1px-gap grid game blank (probe + nonblankCanvasMin step)', async () => {
    const filePath = await writeTempHtml(GAP_GRID_GAME, 'gap-grid.html');

    const smoke = await runVisualSmokeUntil(
      filePath,
      { timeoutMs: 15000, interactions: [NONBLANK_MIN_STEP] },
      (sample) => sample.passed,
    );

    if (smoke.skipped) return; // 无浏览器环境按 skipped 放过，与既有真实浏览器测试口径一致
    expect(smoke.attempted).toBe(true);
    expect(smoke.passed).toBe(true);
    expect(smoke.failures.some((failure) => failure.includes('no nonblank rendered content'))).toBe(false);
    expect(smoke.diagnostics?.nonblankCanvasCount).toBeGreaterThanOrEqual(1);
    const stepResults = smoke.diagnostics?.interactions ?? [];
    expect(stepResults.length).toBeGreaterThanOrEqual(2); // desktop + mobile 各跑一遍
    expect(stepResults.every((step) => step.passed)).toBe(true);
    expect(stepResults.some((step) => step.checks.some((check) => check.includes('nonblank canvas 1 ≥ 1')))).toBe(true);
  });

  it('still judges a truly blank (opaque black) canvas blank', async () => {
    const filePath = await writeTempHtml(OPAQUE_BLANK_CANVAS_GAME, 'opaque-blank.html');

    const smoke = await runVisualSmokeUntil(
      filePath,
      { timeoutMs: 15000, interactions: [NONBLANK_MIN_STEP] },
      (sample) => !sample.passed && sample.failures.some((failure) =>
        failure.includes('visual smoke sampled canvas pixels but found no nonblank rendered content')),
    );

    if (smoke.skipped) return;
    expect(smoke.attempted).toBe(true);
    expect(smoke.passed).toBe(false);
    expect(smoke.failures.some((failure) =>
      failure.includes('visual smoke sampled canvas pixels but found no nonblank rendered content'))).toBe(true);
    expect(smoke.failures.some((failure) => failure.includes('nonblank canvas count 0 < required 1'))).toBe(true);
  });
});
