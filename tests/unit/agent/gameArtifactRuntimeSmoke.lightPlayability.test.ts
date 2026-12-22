import './runtime/browser/smokeHostBundle';
import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { runLightPlayabilitySmoke } from '../../../src/host/agent/runtime/browser/lightPlayabilitySmoke';
import { validateGameArtifact } from '../../../src/host/agent/runtime/gameArtifactValidator';
import { GAME_VALIDATION_TIMEOUTS } from '../../../src/shared/constants/game';

async function writeTempHtml(content: string, fileName = 'game.html'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'code-agent-light-playability-'));
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, content, 'utf-8');
  return filePath;
}

// 复刻 dogfood 实锤的失败形态：加载正常、开始屏正常，一按键开始游玩就抛
// 未捕获 ReferenceError（画敌人引用未定义变量），此前 light 契约完全查不出来。
const CRASH_ON_KEYDOWN_GAME = `
  <!doctype html>
  <html>
  <body>
    <canvas id="game" width="400" height="300"></canvas>
    <script>
      const canvas = document.getElementById('game');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#224';
      ctx.fillRect(0, 0, 400, 300);
      ctx.fillStyle = '#fff';
      ctx.fillText('press any key to start', 120, 150);
      window.addEventListener('keydown', () => {
        ctx.fillRect(enemyX + 18, y + 10, 6, 6); // y is not defined -> uncaught ReferenceError
      });
    </script>
  </body>
  </html>
`;

const HEALTHY_CANVAS_GAME = `
  <!doctype html>
  <html>
  <body>
    <canvas id="game" width="400" height="300"></canvas>
    <script>
      const canvas = document.getElementById('game');
      const ctx = canvas.getContext('2d');
      let x = 20;
      const keys = {};
      window.addEventListener('keydown', (event) => { keys[event.key] = true; });
      window.addEventListener('keyup', (event) => { keys[event.key] = false; });
      function frame() {
        if (keys.ArrowRight) x += 3;
        ctx.fillStyle = '#123';
        ctx.fillRect(0, 0, 400, 300);
        ctx.fillStyle = '#fc0';
        ctx.fillRect(x, 200, 24, 24);
        requestAnimationFrame(frame);
      }
      frame();
    </script>
  </body>
  </html>
`;

// Always blank by construction. Allow the full 1.4s input sequence plus polling headroom.
const BLANK_CANVAS_TIMEOUT_MS = 2_500;

const BLANK_CANVAS_PAGE = `
  <!doctype html>
  <html>
  <body>
    <canvas id="game" width="400" height="300"></canvas>
    <script>
      // 有 canvas、有输入监听，但从不绘制任何内容——用户看到的是全空画面。
      window.addEventListener('keydown', () => {});
    </script>
  </body>
  </html>
`;

// 任务书 Background 的 worked example：400x400、不透明黑底、20px 亮色格子、
// 格间 1px 缝隙。stride 抽样的样本 x ∈ {0, 40, 80, …} 全部落在缝隙列
// （x ≡ 0 (mod 20) 的黑底像素）上，min=max=0 → uniform，把正确画出的
// 棋盘格误判成 "canvas stayed blank"。
const GAP_GRID_GAME = `
  <!doctype html>
  <html>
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

// 反向对照：整幅不透明纯黑同样没有任何非空渲染内容（彩色判定要求 r+g+b > 28，
// 均匀度判定要求 max-min ≥ 8），逐像素 min/max 修前后都必须继续判空。
const OPAQUE_BLANK_CANVAS_PAGE = `
  <!doctype html>
  <html>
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

describe('runLightPlayabilitySmoke', () => {
  it('fails when keyboard input triggers an uncaught runtime error', async () => {
    const filePath = await writeTempHtml(CRASH_ON_KEYDOWN_GAME, 'crash-on-keydown.html');

    const smoke = await runLightPlayabilitySmoke(filePath, GAME_VALIDATION_TIMEOUTS.LIGHT_PLAYABILITY_SMOKE_MS);

    if (smoke.skipped) return; // Playwright 不可用的环境按 skipped 放过，与生产语义一致
    expect(smoke.passed).toBe(false);
    expect(smoke.failures.some((failure) => failure.includes('runtime page errors'))).toBe(true);
    expect(smoke.failures.some((failure) => failure.includes('ReferenceError'))).toBe(true);
  });

  it('passes a healthy canvas game that renders and takes input', async () => {
    const filePath = await writeTempHtml(HEALTHY_CANVAS_GAME, 'healthy.html');

    const smoke = await runLightPlayabilitySmoke(filePath, GAME_VALIDATION_TIMEOUTS.LIGHT_PLAYABILITY_SMOKE_MS);

    if (smoke.skipped) return;
    expect(smoke.passed).toBe(true);
    expect(smoke.checks.some((check) => check.includes('light playability smoke passed'))).toBe(true);
  });

  it('fails when the canvas stays blank before and after input', async () => {
    const filePath = await writeTempHtml(BLANK_CANVAS_PAGE, 'blank.html');

    const smoke = await runLightPlayabilitySmoke(filePath, BLANK_CANVAS_TIMEOUT_MS);

    if (smoke.skipped) return;
    expect(smoke.passed).toBe(false);
    expect(smoke.failures.some((failure) => failure.includes('nonblank rendered content'))).toBe(true);
  });
});

describe('validateGameArtifact light contract + playability smoke', () => {
  it('light contract now catches the crash-on-play artifact that previously passed', async () => {
    const filePath = await writeTempHtml(
      CRASH_ON_KEYDOWN_GAME.replace(
        '<script>',
        `<script>
          window.__GAME_META__ = { domain: 'game', subtype: 'platformer', controls: { ArrowRight: 'move' } };
        </script>
        <script>`,
      ),
      'crash-light.html',
    );

    const result = await validateGameArtifact(filePath, {
      contractLevel: 'light',
      runLightPlayabilitySmoke: true,
      lightPlayabilitySmokeTimeoutMs: GAME_VALIDATION_TIMEOUTS.LIGHT_PLAYABILITY_SMOKE_MS,
    });

    expect(result.shouldValidate).toBe(true);
    if (result.playabilitySmoke?.skipped) return;
    expect(result.passed).toBe(false);
    expect(result.failures.some((failure) => failure.includes('runtime page errors'))).toBe(true);
  });

  it('light contract without the playability flag keeps its previous lenient behavior', async () => {
    const filePath = await writeTempHtml(HEALTHY_CANVAS_GAME, 'healthy-light.html');

    const result = await validateGameArtifact(filePath, { contractLevel: 'light' });

    expect(result.playabilitySmoke).toBeUndefined();
  });
});

describe('runLightPlayabilitySmoke canvas sampling (1px gap grids)', () => {
  // 并发真浏览器测试共用本机 Chrome 启动链：findAvailablePort 存在 TOCTOU 竞态
  // （bind port 0 → close → Chrome 稍后才 bind），多个 vitest worker 并行起 Chrome
  // 时可能拿到同一个 CDP 端口，waitForCdpEndpoint 在自家 Chrome 的退出被检测到之前
  // 就可能连上对方的实例，随后采样读到别的测试的空白页面 → 假 "canvas stayed blank"
  // （负载高时约 1/6 概率，调查见证据档 flake 节）。生产根因
  // （src/host/services/infra/browserProvider.ts 的 findAvailablePort）超出本单范围，
  // 测试侧用有限重试兜底：真回归（采样退化）每次尝试都同样红，重试不会掩盖。
  async function runLightSmokeUntil(
    filePath: string,
    timeoutMs: number,
    expect: (smoke: Awaited<ReturnType<typeof runLightPlayabilitySmoke>>) => boolean,
  ): Promise<Awaited<ReturnType<typeof runLightPlayabilitySmoke>>> {
    let smoke: Awaited<ReturnType<typeof runLightPlayabilitySmoke>> | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      smoke = await runLightPlayabilitySmoke(filePath, timeoutMs);
      if (smoke.skipped || expect(smoke)) return smoke;
    }
    return smoke!;
  }

  it('does not judge a gap-separated grid game blank after load and input', async () => {
    const filePath = await writeTempHtml(GAP_GRID_GAME, 'gap-grid.html');

    const smoke = await runLightSmokeUntil(
      filePath,
      GAME_VALIDATION_TIMEOUTS.LIGHT_PLAYABILITY_SMOKE_MS,
      (sample) => sample.passed,
    );

    if (smoke.skipped) return; // Playwright 不可用的环境按 skipped 放过，与生产语义一致
    expect(smoke.attempted).toBe(true);
    expect(smoke.passed).toBe(true);
    expect(smoke.failures.some((failure) => failure.includes('canvas stayed blank'))).toBe(false);
    expect(smoke.checks.some((check) => check.includes('light playability smoke passed'))).toBe(true);
  });

  it('still judges an opaque-black-only canvas blank', async () => {
    const filePath = await writeTempHtml(OPAQUE_BLANK_CANVAS_PAGE, 'opaque-blank.html');

    const smoke = await runLightSmokeUntil(
      filePath,
      BLANK_CANVAS_TIMEOUT_MS,
      (sample) => !sample.passed && sample.failures.some((failure) =>
        failure.includes('canvas stayed blank after load and keyboard input')),
    );

    if (smoke.skipped) return;
    expect(smoke.attempted).toBe(true);
    expect(smoke.passed).toBe(false);
    expect(smoke.failures.some((failure) =>
      failure.includes('canvas stayed blank after load and keyboard input'))).toBe(true);
  });
});
