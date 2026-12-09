import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// esbuild onLoad 收到的是本机绝对路径：Windows 上是反斜杠。
// 只写 `\/` 的 node_modules 过滤器在 Windows 上静默不匹配（v0.34.0 Windows 发版腿挂在 ink 的 TLA）。
describe('esbuild.config.ts onLoad 文件路径过滤器', () => {
  const source = readFileSync(path.resolve(import.meta.dirname, '../../esbuild.config.ts'), 'utf8');
  const filters = [...source.matchAll(/onLoad\(\{\s*filter:\s*\/(.+?)\/\s*\}/g)].map((m) => new RegExp(m[1]));

  it('有被检查的过滤器', () => {
    expect(filters.length).toBeGreaterThan(0);
  });

  it.each([
    'node_modules/ink/build/reconciler.js',
    'node_modules/marked-terminal/dist/index.js',
  ])('%s 在 POSIX 和 Windows 路径下都能匹配', (rel) => {
    const posix = `/repo/${rel}`;
    const win = `C:\\repo\\${rel.replaceAll('/', '\\')}`;
    const matched = filters.filter((re) => re.test(posix));
    expect(matched.length).toBe(1);
    expect(matched[0].test(win)).toBe(true);
  });
});
