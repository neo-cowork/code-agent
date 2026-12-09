import { describe, expect, it } from 'vitest';
import { app } from '../../../src/host/platform';
import { MANAGED_BROWSER_ARTIFACT_DIR } from '../../../src/host/services/infra/browser/managedBrowserHelpers';
import { checkBrowserShellDetour, createBrowserShellDetourScope } from '../../../src/host/tools/browserShellDetourGate';

const url = 'http://127.0.0.1:4173/badminton';
const titlePrompt = `打开这个页面让我自己填：${url}`;
const scenarioPrompt = `帮我打开社区羽毛球活动的报名页 ${url}，页面先留着别关，我自己来填`;

describe('OS browser detours', () => {
  it('does not let a drafted helper plan opt out for the user', () => {
    const plan = `用系统默认浏览器打开报名页 ${url}`;
    const scope = createBrowserShellDetourScope('test-task', plan, 'auxiliary', scenarioPrompt);
    expect(checkBrowserShellDetour(scope, 'Bash', `open "${url}"`, process.cwd()))
      .toMatchObject({ metadata: { code: 'BROWSER_SHELL_OPEN_DETOUR' } });
  });

  it('honors a user-named browser when a drafted helper plan leaves it out', () => {
    const scope = createBrowserShellDetourScope('test-task', scenarioPrompt, 'auxiliary', `用我电脑上的 Chrome 打开 ${url}`);
    expect(checkBrowserShellDetour(scope, 'Bash', `open "${url}"`, process.cwd())).toBeUndefined();
  });

  it.each([
    [scenarioPrompt, `open "${url}"`, 'auxiliary'],
    [scenarioPrompt, `open -a "Google Chrome" ${url}`, 'auxiliary'],
    [titlePrompt, `env /usr/bin/open -g --url ${url}`, 'foreground'],
    ['让我自己填', `bash -c 'xdg-open "${url}"'`, 'foreground'],
    [`Open this page: ${url}`, `open -gu${url}`, 'foreground'],
    [`I will fill it in myself: ${url}`, `open "${url}"`, 'foreground'],
    [`I’ll fill it myself: ${url}`, `open "${url}"`, 'foreground'],
    [`打开页面：${url}`, `open "${url}"`, 'foreground'],
    [`打开页面：${url}/chrome`, `open "${url}"`, 'foreground'],
    ['Keep the page open', 'open https://example.test/new', 'auxiliary'],
  ] as const)('routes %s away from %s in a %s run', (prompt, command, mode) => {
    const scope = createBrowserShellDetourScope('test-task', prompt, mode);
    expect(checkBrowserShellDetour(scope, 'Bash', command, process.cwd())).toMatchObject({
      success: false,
      error: expect.stringContaining('browser_action navigate with engine="managed"'),
      metadata: { code: 'BROWSER_SHELL_OPEN_DETOUR' },
    });
  });

  it.each([
    [`用我电脑上的 Chrome 打开 ${url}`, `open "${url}"`, 'auxiliary'],
    [`用默认浏览器打开这个页面，我自己填：${url}`, `open "${url}"`, 'foreground'],
    [`Open the page in my browser so I can fill it myself: ${url}`, `xdg-open "${url}"`, 'foreground'],
    [`Check the API response at ${url}`, `open "${url}"`, 'auxiliary'],
    [titlePrompt, 'open report.html', 'auxiliary'],
    [titlePrompt, `echo open "${url}"`, 'auxiliary'],
    [titlePrompt, `open -a "${url}" report.html`, 'auxiliary'],
    [titlePrompt, `open -a "Sample App" --args "${url}"`, 'auxiliary'],
    [scenarioPrompt, `curl "${url}"`, 'foreground'],
    [scenarioPrompt, `cp "${app.getPath('userData')}/${MANAGED_BROWSER_ARTIFACT_DIR}/page.png" copy.png`, 'foreground'],
  ] as const)('leaves %s with %s on the existing %s path', (prompt, command, mode) => {
    const scope = createBrowserShellDetourScope('test-task', prompt, mode);
    expect(checkBrowserShellDetour(scope, 'Bash', command, process.cwd())).toBeUndefined();
  });
});
