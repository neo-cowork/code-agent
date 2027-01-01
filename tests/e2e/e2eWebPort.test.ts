import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractRendererHtmlAssetPaths,
  resolveE2eTraceMode,
  resolveE2eVideoMode,
  resolveE2eWebPort,
  resolveE2eWebServerConfig,
} from './e2eWebPort';

const VALID_INDEX_HTML = `<!DOCTYPE html>
<html>
  <head>
    <!-- <script src="./assets/commented-out.js"></script> -->
    <link rel="icon" href="./favicon.ico" />
    <script type="module" crossorigin src="./assets/index-abc123.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/vendor-def456.js">
    <link rel="stylesheet" crossorigin href="/assets/index-ghi789.css?v=1">
    <script src="https://cdn.example.invalid/ignored.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>`;

describe('resolveE2eWebPort', () => {
  it('保留显式 E2E_WEB_PORT 并拒绝非法端口字符串', () => {
    expect(resolveE2eWebPort({ explicitPort: '18180', pid: 12_001 })).toBe(18_180);
    expect(() => resolveE2eWebPort({ explicitPort: 'not-a-port', pid: 12_001 })).toThrow(/Invalid E2E_WEB_PORT/);
    expect(() => resolveE2eWebPort({ explicitPort: '70000', pid: 12_001 })).toThrow(/Invalid E2E_WEB_PORT/);
  });

  it('为两个并发运行实例派生不同的高位端口', () => {
    const first = resolveE2eWebPort({ explicitPort: undefined, pid: 12_001 });
    const second = resolveE2eWebPort({ explicitPort: undefined, pid: 12_002 });

    expect(first).toBeGreaterThanOrEqual(20_000);
    expect(second).toBeGreaterThanOrEqual(20_000);
    expect(first).not.toBe(second);
  });

  it('起前探测到端口被占用时顺延', () => {
    const derivedPort = resolveE2eWebPort({ explicitPort: undefined, pid: 12_003 });
    const port = resolveE2eWebPort({
      explicitPort: undefined,
      pid: 12_003,
      isPortInUse: (candidate) => candidate === derivedPort,
    });

    expect(port).toBe(derivedPort + 1);
  });
});

describe('extractRendererHtmlAssetPaths', () => {
  it('解析 index.html 中的本地 script/link 资源并忽略注释与外链', () => {
    expect(extractRendererHtmlAssetPaths(VALID_INDEX_HTML)).toEqual([
      'dist/renderer/favicon.ico',
      'dist/renderer/assets/index-abc123.js',
      'dist/renderer/assets/vendor-def456.js',
      'dist/renderer/assets/index-ghi789.css',
    ]);
  });
});

describe('resolveE2eWebServerConfig', () => {
  const repoRoot = '/fake/worktree';
  const existing = (files: string[]) => (target: string) =>
    files.includes(path.relative(repoRoot, target).split(path.sep).join('/'));
  const readHtml = (html: string) => () => html;

  it('默认禁止复用未经核验的已有服务（防端口抢占误删其他实例数据），仅显式 E2E_REUSE_EXISTING_SERVER=1 且非 CI/local-model 时启用', () => {
    const config = resolveE2eWebServerConfig({
      env: {},
      repoRoot,
      pid: 12_010,
      isPortInUse: () => false,
      existsSync: existing([]),
    });

    expect(config.callerPinnedPort).toBe(false);
    expect(config.reuseExistingServer).toBe(false);
    expect(config.webPort).toBeGreaterThanOrEqual(20_000);
    expect(config.video).toBe('retain-on-failure');
    expect(config.trace).toBe('retain-on-failure');
    expect(config.skipBuild).toBe(false);
    expect(config.command).toContain('npm run build:web && npm run build:renderer');

    const optedIn = resolveE2eWebServerConfig({
      env: { E2E_REUSE_EXISTING_SERVER: '1' },
      repoRoot,
      pid: 12_010,
      isPortInUse: () => false,
      existsSync: existing([]),
    });
    expect(optedIn.reuseExistingServer).toBe(true);
  });

  it('worker 进程继承父进程派生的 E2E_WEB_PORT + E2E_WEB_PORT_DERIVED=1 时仍识别为派生端口且默认不复用其他实例', () => {
    const config = resolveE2eWebServerConfig({
      env: { E2E_WEB_PORT: '24567', E2E_WEB_PORT_DERIVED: '1' },
      repoRoot,
      pid: 99_999,
      isPortInUse: () => true,
      existsSync: existing([]),
    });

    expect(config.webPort).toBe(24_567);
    expect(config.callerPinnedPort).toBe(false);
    expect(config.reuseExistingServer).toBe(false);
  });

  it('CI 或 local-model 下即使设置 E2E_REUSE_EXISTING_SERVER=1 也强制禁用 reuseExistingServer', () => {
    const explicit = resolveE2eWebServerConfig({
      env: { E2E_WEB_PORT: '18180' },
      repoRoot,
      existsSync: existing([]),
    });
    expect(explicit.callerPinnedPort).toBe(true);
    expect(explicit.reuseExistingServer).toBe(false);

    const ci = resolveE2eWebServerConfig({
      env: { CI: '1', E2E_REUSE_EXISTING_SERVER: '1' },
      repoRoot,
      pid: 12_011,
      isPortInUse: () => false,
      existsSync: existing([]),
    });
    expect(ci.reuseExistingServer).toBe(false);

    const localModel = resolveE2eWebServerConfig({
      env: { CODE_AGENT_E2E_LOCAL_AGENT_MODEL: '1', E2E_REUSE_EXISTING_SERVER: '1' },
      repoRoot,
      pid: 12_012,
      isPortInUse: () => false,
      existsSync: existing([]),
    });
    expect(localModel.reuseExistingServer).toBe(false);
  });

  it('E2E_SKIP_BUILD=1 校验 webServer 与 index.html 引用的全部本地 assets/*，缺任一即回退构建', () => {
    const allFiles = [
      'dist/web/webServer.cjs',
      'dist/web/webServer.bundle.cjs',
      'dist/renderer/index.html',
      'dist/renderer/favicon.ico',
      'dist/renderer/assets/index-abc123.js',
      'dist/renderer/assets/vendor-def456.js',
      'dist/renderer/assets/index-ghi789.css',
    ];
    const ready = resolveE2eWebServerConfig({
      env: { E2E_SKIP_BUILD: '1' },
      repoRoot,
      pid: 12_013,
      isPortInUse: () => false,
      existsSync: existing(allFiles),
      readFileSync: readHtml(VALID_INDEX_HTML),
    });
    expect(ready.skipBuild).toBe(true);
    expect(ready.missingArtifacts).toEqual([]);
    expect(ready.command).not.toContain('npm run build:web');
    expect(ready.command).toContain(`WEB_PORT=${ready.webPort} node dist/web/webServer.cjs`);

    // 保留 index.html 但缺失 dist/renderer/assets/* 时必须回退构建（防白屏 404）
    const halfBuiltRenderer = resolveE2eWebServerConfig({
      env: { E2E_SKIP_BUILD: '1' },
      repoRoot,
      pid: 12_014,
      isPortInUse: () => false,
      existsSync: existing([
        'dist/web/webServer.cjs',
        'dist/web/webServer.bundle.cjs',
        'dist/renderer/index.html',
        'dist/renderer/favicon.ico',
      ]),
      readFileSync: readHtml(VALID_INDEX_HTML),
    });
    expect(halfBuiltRenderer.skipBuildRequested).toBe(true);
    expect(halfBuiltRenderer.skipBuild).toBe(false);
    expect(halfBuiltRenderer.missingArtifacts).toEqual([
      'dist/renderer/assets/index-abc123.js',
      'dist/renderer/assets/vendor-def456.js',
      'dist/renderer/assets/index-ghi789.css',
    ]);
    expect(halfBuiltRenderer.command).toContain('npm run build:web && npm run build:renderer');

    // 0 字节空 index.html 必须回退构建（不能因 "" 为 falsy 跳过资源校验）
    const zeroByteHtml = resolveE2eWebServerConfig({
      env: { E2E_SKIP_BUILD: '1' },
      repoRoot,
      pid: 12_015,
      isPortInUse: () => false,
      existsSync: existing([
        'dist/web/webServer.cjs',
        'dist/web/webServer.bundle.cjs',
        'dist/renderer/index.html',
      ]),
      readFileSync: readHtml(''),
    });
    expect(zeroByteHtml.skipBuild).toBe(false);
    expect(zeroByteHtml.missingArtifacts).toContain('dist/renderer/assets/* (no local <script src> entry in index.html)');

    // 仅有 CSS <link> 而无任何本地 <script src> 入口的残缺 index.html 也必须回退构建
    const cssOnlyHtml = resolveE2eWebServerConfig({
      env: { E2E_SKIP_BUILD: '1' },
      repoRoot,
      pid: 12_016,
      isPortInUse: () => false,
      existsSync: existing([
        'dist/web/webServer.cjs',
        'dist/web/webServer.bundle.cjs',
        'dist/renderer/index.html',
        'dist/renderer/assets/index-ghi789.css',
      ]),
      readFileSync: readHtml(
        '<!DOCTYPE html><html><head><link rel="stylesheet" href="./assets/index-ghi789.css"></head><body></body></html>',
      ),
    });
    expect(cssOnlyHtml.skipBuild).toBe(false);
    expect(cssOnlyHtml.missingArtifacts).toContain('dist/renderer/assets/* (no local <script src> entry in index.html)');

    // 无任何资源引用的空骨架 HTML 同样回退构建
    const emptyHtml = resolveE2eWebServerConfig({
      env: { E2E_SKIP_BUILD: '1' },
      repoRoot,
      pid: 12_017,
      isPortInUse: () => false,
      existsSync: existing([
        'dist/web/webServer.cjs',
        'dist/web/webServer.bundle.cjs',
        'dist/renderer/index.html',
      ]),
      readFileSync: readHtml('<!DOCTYPE html><html><body></body></html>'),
    });
    expect(emptyHtml.skipBuild).toBe(false);
    expect(emptyHtml.missingArtifacts).toContain('dist/renderer/assets/* (no local <script src> entry in index.html)');
  });

  it('正确解析 E2E_RECORD_VIDEO=1、E2E_DISABLE_VIDEO=1 与 E2E_RECORD_TRACE=1', () => {
    expect(resolveE2eVideoMode({})).toBe('retain-on-failure');
    expect(resolveE2eVideoMode({ E2E_RECORD_VIDEO: '1' })).toBe('on');
    expect(resolveE2eVideoMode({ E2E_RECORD_VIDEO: '1', E2E_DISABLE_VIDEO: '0' })).toBe('on');
    expect(resolveE2eVideoMode({ E2E_RECORD_VIDEO: '1', E2E_DISABLE_VIDEO: '1' })).toBe('off');
    expect(resolveE2eTraceMode({})).toBe('retain-on-failure');
    expect(resolveE2eTraceMode({ E2E_RECORD_TRACE: '1' })).toBe('on');
  });
});
