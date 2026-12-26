import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const packageJsonPath = path.join(repoRoot, 'package.json');

// 历史回归文件保留原名：这里曾钉住 dev:cleanup「只杀 LISTEN、不杀 ESTABLISHED client」。
// 端口清理安全性根因修复后，dev 启动不再拥有任何 port-only 发信号路径；外来进程
// 即使 LISTEN 在 5173/8180 也不能仅凭端口被 npm run dev 杀掉。webServer 自己启动前
// 会做带进程身份核验的清理；5173 上的外来服务则原样保留，由开发者手动处理。

describe('package.json dev startup has no port-only signal path', () => {
  it('removes the automatic dev:cleanup sweep and keeps package scripts free of lsof+kill cleanup commands', () => {
    const parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const scripts = parsed.scripts ?? {};

    expect(scripts.dev).toBeTruthy();
    expect(scripts.dev).not.toContain('dev:cleanup');
    expect(scripts['dev:cleanup']).toBeUndefined();

    for (const [name, script] of Object.entries(scripts)) {
      expect(
        script.includes('lsof') && script.includes('kill'),
        `${name} must not authorize signals from port-only lsof matches`,
      ).toBe(false);
    }
  });
});
