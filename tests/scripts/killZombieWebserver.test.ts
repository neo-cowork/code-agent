import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const installScript = path.join(repoRoot, 'scripts', 'tauri-install.sh');
const publishScript = path.join(repoRoot, 'scripts', 'publish-release.sh');

// FB-553 的收尾不变量反过来更严：安装/发布脚本不再拥有「按端口发信号」这条路径。
// 端口相同不能证明进程归属；打包壳启动前的 src-tauri/src/stale_port.rs 已做精确身份核验。
// 这里用注入的 lsof/kill 证明 launch_app 连只读探测和信号命令都不调用；用静态断言钉住
// tauri-install.sh 不再藏第二条 port-only kill 路径。

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function shellQuote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function writeExecutable(file: string, content: string): void {
  fs.writeFileSync(file, content);
  fs.chmodSync(file, 0o755);
}

function buildLaunchHarness(root: string): string {
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  writeExecutable(path.join(binDir, 'lsof'), `#!/bin/bash\necho lsof >> ${shellQuote(path.join(root, 'process-calls'))}\necho 4242\n`);
  writeExecutable(path.join(binDir, 'kill'), `#!/bin/bash\necho "kill $*" >> ${shellQuote(path.join(root, 'process-calls'))}\n`);

  const fnFile = path.join(root, 'launch_app.extracted.sh');
  const sed = spawnSync('sed', ['-n', '/^launch_app() {/,/^}/p', publishScript], { encoding: 'utf8' });
  expect(sed.status, sed.stderr ?? '').toBe(0);
  expect(sed.stdout, 'launch_app() 缺失于 publish-release.sh').toContain('launch_app() {');
  fs.writeFileSync(fnFile, sed.stdout);

  const harnessPath = path.join(root, 'launch_app.harness.sh');
  fs.writeFileSync(
    harnessPath,
    [
      '#!/bin/bash',
      'set -u',
      `export PATH=${shellQuote(binDir)}:$PATH`,
      'log() { echo "[stub-log] $*"; }',
      'open() { echo "[stub-open] $*"; }',
      'APP_NAME="Agent Neo"',
      'DO_INSTALL=1',
      'WEB_PORT=8180',
      `source ${shellQuote(fnFile)}`,
      'launch_app',
      '',
    ].join('\n'),
  );
  fs.chmodSync(harnessPath, 0o755);
  return harnessPath;
}

describe('install/release 脚本没有 port-only 发信号路径（FB-553 收尾）', () => {
  it('publish-release.sh launch_app 不调用 lsof/kill，只交给已核验身份的打包壳清理', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-release-port-signal-'));
    tempRoots.push(root);
    const harness = buildLaunchHarness(root);

    const result = spawnSync('bash', [harness], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('[stub-log] step 7: launch app');
    expect(result.stdout).toContain('[stub-open] -n');
    expect(fs.existsSync(path.join(root, 'process-calls')), 'launch_app 不得调用注入的 lsof/kill').toBe(false);
  });

  it('publish/install 脚本原文没有 lsof 端口清扫或 kill -9 发信号命令', () => {
    for (const scriptPath of [publishScript, installScript]) {
      const script = fs.readFileSync(scriptPath, 'utf8');
      expect(script, `${scriptPath} 不得再按端口清扫`).not.toContain('lsof');
      expect(script, `${scriptPath} 不得再 kill -9`).not.toContain('kill -9');
      expect(script, `${scriptPath} 不得再 xargs kill`).not.toContain('xargs kill');
    }
  });

  it('tauri-install.sh 的 app 关闭 pkill 锚定安装路径，不按裸名字杀 Dev 槽', () => {
    const script = fs.readFileSync(installScript, 'utf8');
    const pkillLines = script
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('pkill '));
    expect(pkillLines).toEqual([
      'pkill -f "$INSTALLED_APP/Contents/MacOS/" 2>/dev/null || true',
      'pkill -f "$APPLICATIONS_DIR/$LEGACY_APP_NAME.app/Contents/MacOS/" 2>/dev/null || true',
    ]);
  });
});
