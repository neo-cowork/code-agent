// @vitest-environment jsdom

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { writeCompleteFixtureEvidenceBundle } from './windowsGuiRealrunFixtureBuilders';

const dir = 'scripts/acceptance/windows-realrun';
const ps = fs.readFileSync(path.join(dir, 'invoke-windows-gui-scenario.ps1'), 'utf8');
const observedWindows = [
  {"name": "", "className": "Shell_TrayWnd", "processId": 7084, "handle": 262328, "controlType": "ControlType.Pane", "isPrint": false},
  {"name": "Agent Neo", "className": "Tauri Window", "processId": 9272, "handle": 262252, "controlType": "ControlType.Window", "isPrint": false},
  {"name": "注册", "className": "relative w-full max-w-md max-h-[90vh] rounded-xl flex flex-col bg-zinc-900 border border-zinc-700 shadow-md dark:shadow-2xl overflow-hidden animate-fadeIn outline-hidden ", "processId": 3596, "handle": 0, "controlType": "ControlType.Window(Owned)", "isPrint": false},
  {"name": "com.linchen.code-agent-siw", "className": "com.linchen.code-agent-sic", "processId": 9272, "handle": 328190, "controlType": "ControlType.Pane", "isPrint": false},
  {"name": "", "className": "Tao Thread Event Target", "processId": 9272, "handle": 197008, "controlType": "ControlType.Pane", "isPrint": false},
  {"name": "C:\\ProgramData\\GitHub\\HostedComputeAgent\\hosted-compute-agent", "className": "CASCADIA_HOSTING_WINDOW_CLASS", "processId": 9948, "handle": 131422, "controlType": "ControlType.Window", "isPrint": false},
  {"name": "System Properties", "className": "#32770", "processId": 6932, "handle": 65680, "controlType": "ControlType.Window", "isPrint": false},
  {"name": "Program Manager", "className": "Progman", "processId": 7084, "handle": 65754, "controlType": "ControlType.Pane", "isPrint": false},
];

function validate(dom: Record<string, unknown>, windows?: typeof observedWindows) {
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'win-overlay-'));
  try {
    const { testedSha, scenario } = writeCompleteFixtureEvidenceBundle(bundle);
    const file = path.join(bundle, 'result.json');
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    const step = result.steps[2];
    Object.assign(step.dom, dom);
    if (windows) {
      step.nativeWindow.observedWindows = windows;
      step.nativeWindow.checkedWindowCount = windows.length;
      const nativeFile = path.join(bundle, 'diagnostics/native-windows.json');
      const native = JSON.parse(fs.readFileSync(nativeFile, 'utf8'));
      native.snapshots[2] = step.nativeWindow;
      fs.writeFileSync(nativeFile, JSON.stringify(native));
    }
    fs.writeFileSync(file, JSON.stringify(result));
    const run = spawnSync(process.execPath, [
      path.join(dir, 'validate-windows-realrun-evidence.mjs'), '--dir', bundle,
      '--expected-sha', testedSha, '--expected-scenario', scenario,
    ], { encoding: 'utf8' });
    return { ok: run.status === 0, status: run.status, stderr: run.stderr.trim() };
  } finally {
    fs.rmSync(bundle, { recursive: true, force: true });
  }
}

function failure(reason: string) {
  return { ok: false, status: 1, stderr: `[windows-realrun-evidence] FAILED\n  - step[ctrl-f-in-session-find]: ${reason}` };
}

it('rejects run 49334996790 auth window even with passing DOM evidence', () => {
  expect(validate({}, observedWindows)).toEqual(failure('auth dialog "注册" still open'));
  expect(validate({}, observedWindows.filter(win => win.name !== '注册')).ok).toBe(true);
});

it('rejects findBarCenterHitsInput false', () => {
  expect(validate({ findBarCenterHitsInput: false })).toEqual(failure('dom.findBarCenterHitsInput must be true'));
});

it('rejects otherDialogCount one', () => {
  expect(validate({ otherDialogCount: 1 })).toEqual(failure('dom.otherDialogCount must be 0'));
});

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

it.each(['注册', '登录', 'Sign up', 'Sign in'])('clicks only the %s X and ignores 搜索会话', title => {
  const probe = new Function(ps.match(/\$authProbe = @"\r?\n([\s\S]+?)^"@/m)![1]);
  document.body.innerHTML = `
    <div role="dialog" aria-label="搜索会话"><button aria-label="关闭"></button></div>
    <div role="dialog" aria-label="${title}"><button>Skip</button><button aria-label="${title.startsWith('Sign') ? 'Close' : '关闭'}"></button></div>`;
  const clicks = vi.fn();
  document.body.onclick = clicks;
  const close = document.querySelectorAll('button')[2];
  close.onclick = () => close.parentElement!.remove();
  expect(probe(false)).toEqual({ open: true, clicked: false });
  expect(probe(true).clicked).toBe(true);
  expect(probe(true)).toEqual({ open: false, clicked: false });
  expect(clicks).toHaveBeenCalledTimes(1);
  expect(clicks.mock.calls[0][0].target).toBe(close);
  document.body.onclick = null;
});

it('measures Ctrl+F input center hits and counts dialogs in the step 3 script', () => {
  const observe = new Function(ps.match(/\$dom3 = Invoke-DomScript[^\n]+@"\r?\n([\s\S]+?)^"@/m)![1]);
  document.body.innerHTML = '<div data-current-session-id><input placeholder="搜索当前会话…"></div>';
  const input = document.querySelector('input')!;
  input.getBoundingClientRect = () => new DOMRect(10, 20, 100, 30);
  expect(observe().findBarCenterHitsInput).toBe(false);
  const hit = vi.fn((): Element => input);
  document.elementFromPoint = hit;
  expect(observe()).toMatchObject({ findBarCenterHitsInput: true, otherDialogCount: 0 });
  expect(hit).toHaveBeenCalledWith(60, 35);
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  hit.mockReturnValue(dialog);
  expect(observe()).toMatchObject({ findBarCenterHitsInput: false, otherDialogCount: 1 });
  input.remove();
  expect(observe().findBarCenterHitsInput).toBe(false);
});

it('polls after ready and asserts dismissal before blur and first Ctrl+P without skipSignInSetup', () => {
  const start = ps.indexOf('$authProbe =');
  const blur = ps.indexOf('document.activeElement.blur');
  expect(ps.indexOf("stage -eq 'ready'")).toBeGreaterThan(0);
  expect(start).toBeGreaterThan(ps.indexOf("stage -eq 'ready'"));
  expect(blur).toBeGreaterThan(start);
  expect(ps.indexOf('Send-AppKeys -Keys $step1Spec.accelerator')).toBeGreaterThan(blur);
  const block = ps.slice(start, blur);
  expect(block).toMatch(/\$poll -lt 16[\s\S]*?\$authProbe -Arguments @\(\$true\)[\s\S]*?Write-ScenarioLog[\s\S]*?Start-Sleep -Milliseconds 250/);
  expect(block).toMatch(/\$authProbe -Arguments @\(\$false\)\).open[\s\S]*?AUTH_DIALOG_NOT_DISMISSED[\s\S]*?throw/);
  expect(block).not.toContain('skipSignInSetup');
  expect(ps).toMatch(/\$step3Passed = .*\(\$dom3.findBarCenterHitsInput -eq \$true\) -and \(\$dom3.otherDialogCount -eq 0\)/);
});
