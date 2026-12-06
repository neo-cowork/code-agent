// Evidence class: hermetic-protocol (mocked session store; production notice entry point). Not real-device proof.
import { homedir, tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fakeHome = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => fakeHome.path ?? actual.homedir() };
});

const saved = vi.hoisted(() => ({ messages: [] as Array<{ id: string; metadata?: Record<string, unknown> }>, opened: [] as string[] }));
vi.mock('node:child_process', () => ({
  execFile: (_file: string, args: string[], cb: (error: null) => void) => { saved.opened.push(args[0] as string); cb(null); },
}));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', () => ({ canRequestEnvGrant: async () => false }));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', async (importOriginal) => ({
  ...await importOriginal<object>(), canOpenEnvSettings: vi.fn(() => true),
}));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => saved.messages,
    addMessageToSession: async (_s: string, m: { id: string; metadata?: Record<string, unknown> }) => { saved.messages.push(m); },
  }),
}));
vi.mock('../../../../../src/host/tools/shell/sandboxFailureDiagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/tools/shell/sandboxFailureDiagnostics')>();
  return { ...actual, sandboxDeniedWritePath: vi.fn(actual.sandboxDeniedWritePath) };
});

import { publishEnvAssistToolNotice } from '../../../../../src/host/permissions/envAssist/toolNotice';
import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { canOpenEnvSettings, openEnvSettings } from '../../../../../src/host/permissions/envAssist/settingsPane';
import { takeApprovedRmLeftovers } from '../../../../../src/host/session/approvedRmSettlementTargets';
import { approvedSingleFileRmGrantForToolApproval } from '../../../../../src/host/tools/shell/approvedRmGrant';
import { getDeleteIncompleteText } from '../../../../../src/shared/i18n/deleteIncomplete';
import { sandboxDeniedWritePath } from '../../../../../src/host/tools/shell/sandboxFailureDiagnostics';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';

const home = homedir();
const platform = process.platform;
const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { value });

type NoticeResult = Parameters<typeof publishEnvAssistToolNotice>[0]['result'];

async function run(toolName: string, result: NoticeResult & { code?: string }, sessionId = `s-${Math.random()}`) {
  const events: Array<{ type: string }> = [];
  const modelResult = { ...result };
  await publishEnvAssistToolNotice({ toolName, result, modelResult, sessionId, runId: 'r', onEvent: (e) => events.push(e) });
  return { notice: result.metadata?.envAssist as EnvAssistNotice | undefined, events, modelResult };
}
// Shapes copied from read.ts (code FS_ERROR + e.message) and bash.ts (stderr text in error).
const readFailure = (path: string, code = 'FS_ERROR') => ({ success: false, error: `EPERM: operation not permitted, open '${path}'`, code });
const bashFailure = (error: string) => ({ success: false, error, metadata: { sandboxed: true } });

describe('perm_files classification', () => {
  beforeEach(() => { saved.messages = []; setPlatform('darwin'); vi.mocked(sandboxDeniedWritePath).mockClear(); });
  afterEach(() => setPlatform(platform));

  it('① Read EPERM on ~/Desktop produces a perm_files card that opens the Files and Folders pane', async () => {
    const { notice, events } = await run('Read', readFailure(`${home}/Desktop/a.txt`));
    expect(notice).toMatchObject({
      id: 'r|perm_files|files', class: 'perm_files', phase: 'needs_user', sentenceKey: 'env.sentence.files',
      action: { kind: 'open_settings_pane', labelKey: 'env.allow.files', payload: { pane: 'filesAndFolders' } },
    });
    expect(saved.messages.find((m) => m.id === 'env-assist:r|perm_files|files')?.metadata?.envAssist).toMatchObject({ class: 'perm_files', action: { payload: { pane: 'filesAndFolders' } } });
    expect(events.map((e) => e.type)).toEqual(['env_assist_notice', 'message']);
  });

  it('② Bash "ls: <home>/Documents: Operation not permitted" produces perm_files, gated by sandboxDeniedWritePath', async () => {
    const text = `ls: ${home}/Documents: Operation not permitted`;
    const { notice } = await run('Bash', bashFailure(text));
    expect(sandboxDeniedWritePath).toHaveBeenCalledWith(text);
    expect(notice).toMatchObject({ class: 'perm_files', action: { kind: 'open_settings_pane', payload: { pane: 'filesAndFolders' } } });
  });

  it('③a no card for a PERMISSION_DENIED permit-gate result', async () => {
    const { notice } = await run('Read', { success: false, error: `permission denied: ${home}/Desktop/a.txt EPERM`, code: 'PERMISSION_DENIED' });
    expect(notice).toBeUndefined();
  });

  it('③b no card for a proven sandbox write denial', async () => {
    const { notice } = await run('Bash', bashFailure(`Error: EPERM: operation not permitted, open '${home}/Desktop/out.txt'\n    at Object.writeFileSync (node:fs:2400:20)`));
    expect(notice).toBeUndefined();
  });

  it.each([
    ['cp', `cp: ${home}/Desktop/a.txt: Operation not permitted`],
    ['sed -i', `sed: couldn't open temporary file ${home}/Downloads/sedAbc123: Operation not permitted`],
    ['tar -C', `tar: ${home}/Documents/out/a.txt: Cannot open: Operation not permitted`],
    ['ffmpeg', `${home}/Desktop/out.mp4: Operation not permitted`],
    ['git clone', `fatal: could not create work tree dir '${home}/Documents/repo': Operation not permitted`],
  ])('r1 no card when the sandbox refuses a write by %s (Neo seatbelt, not macOS privacy)', async (_cmd, text) => {
    expect((await run('Bash', bashFailure(text))).notice).toBeUndefined();
  });

  it('③c no card for a path outside Desktop/Documents/Downloads', async () => {
    expect((await run('Read', readFailure(`${home}/Library/Mail/x`))).notice).toBeUndefined();
    expect((await run('Bash', bashFailure(`ls: ${home}/Desktop2: Operation not permitted`))).notice).toBeUndefined();
  });

  it('③d no card on non-darwin', async () => {
    setPlatform('linux');
    expect((await run('Read', readFailure(`${home}/Desktop/a.txt`))).notice).toBeUndefined();
  });
});

describe('approved rm blocked by macOS privacy', () => {
  let sessionId: string;
  let target: string;

  beforeEach(() => {
    saved.messages = [];
    setPlatform('darwin');
    sessionId = `approved-rm-${Math.random()}`;
    fakeHome.path = realpathSync(mkdtempSync(join(tmpdir(), 'neo-tcc-')));
    mkdirSync(join(fakeHome.path, 'Desktop'));
    target = join(fakeHome.path, 'Desktop', 'temp-draft.txt');
    writeFileSync(target, 'draft');
  });

  afterEach(() => {
    takeApprovedRmLeftovers(sessionId, 'r', 'delegated', false);
    rmSync(fakeHome.path!, { recursive: true });
    fakeHome.path = undefined;
    setPlatform(platform);
    vi.useRealTimers();
  });

  function mint() {
    expect(approvedSingleFileRmGrantForToolApproval({
      approvalSource: 'user', toolName: 'Bash', params: { command: 'rm -v ~/Desktop/temp-draft.txt; echo "exit=$?"' },
      permissionRequest: { tool: 'Bash', type: 'command', details: { sandbox: { applied: true } } },
      sessionId, runId: 'r', context: {}, workingDirectory: fakeHome.path!, policyEnforcer: null,
    })).toBe(target);
  }

  const expectedNotice = {
    class: 'perm_files', sentenceKey: 'env.sentence.filesDelete',
    action: { kind: 'open_settings_pane', labelKey: 'env.allow.files', payload: { pane: 'filesAndFolders' } },
  };

  const rmDiagnostic = () => `rm: ${target}: Operation not permitted`;
  const echoResult = () => ({ success: true, output: `exit=1\n\n[stderr]: ${rmDiagnostic()}` });

  it('shows the Files and Folders card after an approved rm fails behind a successful exit-status echo', async () => {
    mint();
    const { notice, modelResult } = await run('Bash', echoResult(), sessionId);
    expect(notice).toMatchObject(expectedNotice);
    expect(saved.messages.at(-1)?.metadata?.envAssist).toMatchObject(expectedNotice);
    expect(modelResult.metadata?.envAssist).toMatchObject(expectedNotice);
    expect(modelResult.error).toContain('The card has an Open Files and Folders settings button.');
    expect(modelResult.error).toContain('use that button to open Files and Folders in System Settings, allow Neo there, then retry the deletion');
    expect(modelResult.error).not.toContain('an allow button');
    expect(modelResult.output).toBeUndefined();
  });

  it('directs the user to System Settings manually when the approved rm card cannot open it', async () => {
    mint();
    vi.mocked(canOpenEnvSettings).mockReturnValueOnce(false);
    const { notice, modelResult } = await run('Bash', echoResult(), sessionId);
    expect(notice).toMatchObject({ class: 'perm_files', phase: 'unsupported', sentenceKey: 'env.sentence.filesDelete' });
    expect(notice?.action).toBeUndefined();
    expect(modelResult.metadata?.envAssist).toEqual(notice);
    expect(modelResult.error).toContain('The card has no button');
    expect(modelResult.error).toContain('open System Settings on the Mac, go to Privacy & Security > Files and Folders, allow Neo there, then retry the deletion');
    expect(modelResult.error).not.toContain('use that button');
  });

  it('shows the Files and Folders card for a failed approved rm and replaces the sandbox failure code', async () => {
    mint();
    const result = { success: false, error: `Command failed\n[stderr]: rm: cannot remove '${target}': Operation not permitted`,
      metadata: { failureCode: 'sandbox-approved-rm-still-denied' } };
    expect((await run('Bash', result, sessionId)).notice).toMatchObject(expectedNotice);
    expect(result.metadata).not.toHaveProperty('failureCode');
  });

  it('preserves the sandbox classification when no grant was minted for the path in this session', async () => {
    const result = bashFailure(rmDiagnostic());
    expect((await run('Bash', result, sessionId)).notice).toBeUndefined();
    expect(result.error).toBe(rmDiagnostic());
    expect(sandboxDeniedWritePath(rmDiagnostic())).toBe(target);
    expect((await run('Bash', echoResult(), sessionId)).notice).toBeUndefined();

    mint();
    expect((await run('Bash', echoResult(), 'another-session')).notice).toBeUndefined();
    expect((await run('Bash', bashFailure(rmDiagnostic().replace('temp-draft', 'different')), sessionId)).notice).toBeUndefined();
  });

  it('does not attribute a denial to macOS after the grant expires or on another platform', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    mint();
    setPlatform('linux');
    expect((await run('Bash', echoResult(), sessionId)).notice).toBeUndefined();
    setPlatform('darwin');
    vi.setSystemTime(Date.now() + 5 * 60 * 1000);
    expect((await run('Bash', echoResult(), sessionId)).notice).toBeUndefined();
  });

  it('settles the leftover with the System Settings reason in Chinese and English', async () => {
    mint();
    await run('Bash', echoResult(), sessionId);
    const { leftoverPaths, deletePrivacyFolder } = takeApprovedRmLeftovers(sessionId, 'r', 'delegated', true);
    expect(leftoverPaths).toEqual([target]);
    expect(getDeleteIncompleteText('zh', deletePrivacyFolder).reason).toMatch(/系统设置.*桌面.*重试.*重新打开 Neo/);
    expect(getDeleteIncompleteText('en', deletePrivacyFolder).reason).toMatch(/Desktop in System Settings.*Retry.*reopen Neo/);
  });

  it('drops the privacy cause when the file is gone at settlement', async () => {
    mint();
    await run('Bash', echoResult(), sessionId);
    rmSync(target);
    expect(takeApprovedRmLeftovers(sessionId, 'r', 'delegated', true)).toEqual({ leftoverPaths: [] });
  });
});

describe('act IPC for filesAndFolders', () => {
  let handler: HandlerFn | undefined;
  beforeEach(() => { vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; }); });
  afterEach(() => vi.restoreAllMocks());

  it('④ open_settings_pane reaches openEnvSettings(filesAndFolders) with the Privacy_FilesAndFolders URL', async () => {
    const notice: EnvAssistNotice = {
      id: 'n', sessionId: 's', runId: 'r', class: 'perm_files', phase: 'needs_user', sentenceKey: 'env.sentence.files',
      target: { id: 'files', labelKey: 'env.target.files' },
      action: { kind: 'open_settings_pane', labelKey: 'env.allow.files', payload: { pane: 'filesAndFolders' } },
      resume: { mode: 'manual' }, updatedAt: 1,
    };
    const open = vi.fn(async (pane: string) => pane === 'filesAndFolders');
    registerEnvAssistHandlers({ available: () => true, open, findNotice: async () => notice });
    const res = await handler!({} as never, { action: 'act', payload: { noticeId: 'n', actionKind: 'open_settings_pane', payload: { pane: 'filesAndFolders' } } });
    expect(res).toMatchObject({ data: { status: 'opened' } });
    expect(open).toHaveBeenCalledWith('filesAndFolders');
  });

  it('④ the real openEnvSettings accepts the pane and passes a URL ending Privacy_FilesAndFolders to open', async () => {
    expect(await openEnvSettings('filesAndFolders')).toBe(true);
    expect(saved.opened[0]).toMatch(/Privacy_FilesAndFolders$/);
  });
});
