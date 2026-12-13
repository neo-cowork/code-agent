import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');

// 12-13：CLI 从不初始化插件系统，ToolSearch 能搜到 Browser / validate_html_in_app 的
// 元数据却没有注册的工具（"searchable metadata has no registered protocol tool"）。
// 与网页端 f11d79b88 同一根因，网页端补了、CLI 漏了。
describe('CLI plugin system startup', () => {
  const source = readFileSync(path.join(root, 'src/cli/bootstrap.ts'), 'utf8');

  it('initializes the plugin system outside --bare and gates the first run on it', () => {
    const guard = source.indexOf('if (!cliBareMode) {\n    pluginsInitPromise = (async () => {');
    expect(guard).toBeGreaterThan(0);
    expect(source.indexOf('await initPluginSystem();', guard)).toBeGreaterThan(guard);
    expect(source).toContain('await Promise.all([mcpInitPromise, pluginsInitPromise]);');
  });

  it('shuts the plugin system down on cleanup', () => {
    const cleanup = source.indexOf('export async function cleanup()');
    expect(source.indexOf('await shutdownPluginSystem();', cleanup)).toBeGreaterThan(cleanup);
  });
});
