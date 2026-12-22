import './previewHostInProcess';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { expect, it, vi } from 'vitest';
import { runArtifactPreviewHealth } from '../../../../../src/host/agent/runtime/browser/artifactPreviewHealth';

// Recorded through runArtifactPreviewHealth before moving the browser work.
const baseline = [
  ['cdp', [], true],
  ['bundled', [], true],
  ['broken', ['broken_image', 'console_error'], false],
  ['dead', ['button_no_response'], false],
  ['truncated', ['html_incomplete'], false],
  ['skipped', [], true, true],
  ['checkerFailed', ['page_error'], false, undefined, true],
] as const;

for (const [name, findings, pass, skip, failed] of baseline) {
  it(name, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'preview-test-'));
    const file = path.join(dir, 'index.html');
    try {
      vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
      vi.stubEnv('CODE_AGENT_BROWSER_PROVIDER', ['cdp', 'skipped'].includes(name) ? 'system-chrome-cdp' : 'playwright-bundled');
      vi.stubEnv('CHROME_PATH', name === 'skipped' ? path.join(dir, 'missing') : chromium.executablePath());
      const extra = name === 'broken' ? '<img src="missing.png">' : name === 'dead' ? '<button>Join</button>' : '';
      const end = name === 'truncated' ? '' : '</body></html>';
      if (name !== 'checkerFailed') {
        await writeFile(file, '<!doctype html><html><body><main>Spring book club meets on Saturdays.' + extra + '</main>' + end);
      }
      const result = await runArtifactPreviewHealth(file, {
        locale: 'en', viewports: [{ name: 'desktop', width: 1280, height: 720 }],
      });
      const { route, passed, skipped, checkerFailed } = result;
      const codes = result.findings.map(finding => finding.code);
      expect({ route, codes, passed, skipped, checkerFailed }).toEqual({
        route: 'self-started-chrome', codes: findings, passed: pass, skipped: skip, checkerFailed: failed,
      });
      if (name === 'cdp') expect(result.checks.join(' ')).toContain('passed via system Chrome CDP');
      if (name === 'bundled') {
        expect(result.checks.join(' ')).toContain('passed via Playwright bundled Chromium');
        expect(result.checks.join(' ')).not.toContain('fell back to system Chrome CDP');
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
}
