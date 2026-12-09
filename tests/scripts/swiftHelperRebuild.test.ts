// Swift 小工具的增量构建判断（N-FIX-SWIFT-HELPER-STALE-BUILD）：
// worktree-bootstrap 把主树旧产物拷进来后，产物时间比源码新；按时间判断会永远跳过编译。
// 用假 swiftc / uname 真跑构建脚本，不需要真编译器。
import { afterEach, describe, expect, it } from 'vitest';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO = resolve(__dirname, '../..');
let dir = '';

function setup(): { run: () => string } {
  dir = mkdtempSync(join(tmpdir(), 'swift-helper-'));
  const bin = join(dir, 'bin');
  const scripts = join(dir, 'scripts');
  const runtimeAssets = join(scripts, 'runtime-assets');
  for (const d of [bin, scripts, runtimeAssets]) mkdirSync(d, { recursive: true });
  // 假 swiftc：把 -o 指定的产物写成「新编」
  writeFileSync(join(bin, 'swiftc'), '#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done\necho fresh > "$out"\n');
  writeFileSync(join(bin, 'uname'), '#!/bin/bash\necho Darwin\n');
  for (const f of ['swiftc', 'uname']) chmodSync(join(bin, f), 0o755);
  copyFileSync(join(REPO, 'scripts/build-audio-capture.sh'), join(scripts, 'build-audio-capture.sh'));
  for (const n of ['system-audio-capture', 'voice-aec-io']) writeFileSync(join(scripts, `${n}.swift`), `// ${n} v1\n`);
  writeFileSync(join(runtimeAssets, 'microphone-capture.swift'), '// microphone-capture v1\n');
  return {
    run: () => spawnSync('bash', [join(scripts, 'build-audio-capture.sh')], {
      encoding: 'utf-8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SWIFT_BUILD_ARCH: '' },
    }).stdout,
  };
}

afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = '';
  }
});

describe('Swift 小工具按源码内容判断是否重编', () => {
  it('拷来的旧产物比源码新也会重编；第二次跳过；改源码再重编', () => {
    const { run } = setup();
    const out = join(dir, 'scripts/system-audio-capture');
    const micOut = join(dir, 'scripts/microphone-capture');
    writeFileSync(out, 'stale');
    writeFileSync(micOut, 'stale');
    const future = new Date(Date.now() + 60_000);
    utimesSync(out, future, future); // 模拟 worktree 引导拷来的产物：时间比源码新
    utimesSync(micOut, future, future);

    const first = run();
    expect(first).toContain('→ 编译 system-audio-capture');
    expect(first).toContain('→ 编译 microphone-capture');
    expect(readFileSync(out, 'utf-8')).toBe('fresh\n');
    expect(readFileSync(micOut, 'utf-8')).toBe('fresh\n');

    const second = run();
    expect(second).toContain('✓ system-audio-capture 已是最新');
    expect(second).toContain('✓ microphone-capture 已是最新');

    writeFileSync(join(dir, 'scripts/system-audio-capture.swift'), '// v2\n');
    writeFileSync(join(dir, 'scripts/runtime-assets/microphone-capture.swift'), '// v2\n');
    const third = run();
    expect(third).toContain('→ 编译 system-audio-capture');
    expect(third).toContain('→ 编译 microphone-capture');
  });

  it.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/swiftc'))(
    '真 swiftc 可通过 build-audio-capture.sh 编译 arm64 与 x86_64 架构的 microphone-capture',
    { timeout: 60_000 },
    () => {
      dir = mkdtempSync(join(tmpdir(), 'swift-mic-real-'));
      const scripts = join(dir, 'scripts');
      const runtimeAssets = join(scripts, 'runtime-assets');
      mkdirSync(runtimeAssets, { recursive: true });
      copyFileSync(join(REPO, 'scripts/build-audio-capture.sh'), join(scripts, 'build-audio-capture.sh'));
      copyFileSync(join(REPO, 'scripts/system-audio-capture.swift'), join(scripts, 'system-audio-capture.swift'));
      copyFileSync(join(REPO, 'scripts/voice-aec-io.swift'), join(scripts, 'voice-aec-io.swift'));
      copyFileSync(
        join(REPO, 'scripts/runtime-assets/microphone-capture.swift'),
        join(runtimeAssets, 'microphone-capture.swift'),
      );

      for (const arch of ['arm64', 'x86_64'] as const) {
        const res = spawnSync('bash', [join(scripts, 'build-audio-capture.sh')], {
          encoding: 'utf-8',
          env: { ...process.env, SWIFT_BUILD_ARCH: arch },
        });
        expect(res.status, res.stderr).toBe(0);
        expect(res.stdout).toContain(`→ 编译 microphone-capture (target=${arch})`);

        const binPath = join(scripts, 'microphone-capture');
        const fileRes = spawnSync('file', [binPath], { encoding: 'utf-8' });
        expect(fileRes.status).toBe(0);
        expect(fileRes.stdout).toContain(`Mach-O 64-bit executable ${arch}`);

        const lipoRes = spawnSync('lipo', ['-archs', binPath], { encoding: 'utf-8' });
        expect(lipoRes.status).toBe(0);
        expect(lipoRes.stdout.trim()).toBe(arch);
      }
    },
  );
});
