// @vitest-environment jsdom
// Trying and running learned Excel steps as the user sees it: the words of the
// interface in both languages, and what is sent to the host.
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { synthesizeDemo } from '../../../src/host/services/surfaceExecution/demoDraft';
import type { DemoDraft, DemoTrial } from '../../../src/shared/contract/demoDraft';
import type { DesktopAccess, DesktopReadback } from '../../../src/shared/contract/desktopDemo';
import type { DemoRunState, DemoSkill } from '../../../src/shared/contract/demoRun';
import { IPC_DOMAINS, SKILL_CHANNELS } from '../../../src/shared/ipc';
import { demoReadiness } from '../../../src/shared/contract/demoDraft';

const state = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh, en } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: state.language === 'zh' ? zh : en, language: state.language }) };
});
// The host: what each action answers, and every request that reached it.
const shell = vi.hoisted(() => ({
  reply: {} as Record<string, unknown>,
  calls: [] as { action: string; payload: Record<string, unknown> }[],
  confirm: vi.fn(), reveal: vi.fn(),
}));
// The + menu reads these stores. Only what it asks for is answered.
const session = vi.hoisted(() => ({
  currentSessionId: undefined as string | undefined, sessions: [{ id: 'c', workingDirectory: '/reports' }],
  messages: [], updateSessionMemoryMode: vi.fn(), createSession: vi.fn(),
}));
const registry = vi.hoisted(() => ({
  setActiveAgentId: vi.fn(), openCapabilityHub: vi.fn(), openSettingsTab: vi.fn(),
  entries: [] as unknown[], activeAgentId: null as string | null, skills: [] as unknown[],
}));
vi.mock('../../../src/renderer/stores/sessionStore', async () => {
  const { create } = await import('zustand');
  return { useSessionStore: create(() => session) };
});
vi.mock('../../../src/renderer/stores/agentRegistryStore', async () => {
  const { create } = await import('zustand');
  return { useAgentRegistryStore: create(() => registry) };
});
vi.mock('../../../src/renderer/stores/appStore', async () => {
  const { create } = await import('zustand');
  return { useAppStore: create(() => registry) };
});
vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({ skills: registry.skills, connectors: [], mcpServers: [], items: [] }),
}));
vi.mock('../../../src/renderer/services/typedInvoke', () => ({
  typedInvoke: async () => { throw new Error('not used'); },
  typedInvokeDomain: async (_schema: unknown, request: { action: string; payload?: Record<string, unknown> }) => {
    shell.calls.push({ action: request.action, payload: request.payload ?? {} });
    const data = shell.reply[request.action];
    return data instanceof Error ? { success: false, error: { message: data.message } } : { success: true, data };
  },
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { on: vi.fn(() => () => {}), invoke: shell.confirm, invokeDomain: shell.reveal },
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ pickNativeFile: async () => null }));
vi.mock('../../../src/renderer/utils/platform', () => ({ isTauriMode: () => false }));

import { DemoDraftEditor } from '../../../src/renderer/components/workbench/DemoDraftEditor';
import { DemoTrialPanel } from '../../../src/renderer/components/workbench/DemoTrialPanel';
import { DesktopRunDialog } from '../../../src/renderer/components/workbench/DesktopRunDialog';
import { DesktopDemoCard } from '../../../src/renderer/components/features/chat/ChatInput/DesktopDemoCard';
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';
import { useDesktopDemoStore } from '../../../src/renderer/stores/desktopDemoStore';

const source = { appId: 'com.microsoft.Excel' as const, fileName: '季度销售.xlsx' };
const shown = [
  { kind: 'cell' as const, sheet: '销售明细', address: 'E2', value: '85' },
  { kind: 'sheet' as const, sheet: '汇总' },
  { kind: 'copy' as const, fileName: '季度销售-副本.xlsx' },
];
const headers = ['订单号', '订单日期', '区域', '产品', '数量', '销售额（元）'];

function draft(language: 'zh' | 'en' = 'zh', edit?: (made: DemoDraft) => void) {
  const made = synthesizeDemo({ source, steps: shown }, language);
  made.steps[0].value!.source = 'fixed';
  edit?.(made);
  return made;
}
const readback: DesktopReadback = { passed: true, sheet: '销售明细', headers, rows: 12, column: '销售额（元）',
  total: 400000, problems: [] };
const ok = (step: number) => ({ step, verdict: 'ok' as const });
const passed = (): DemoTrial => ({ passed: true, intercepted: 0, results: [ok(1), ok(2), ok(3)], readback });
const granted: DesktopAccess = { accessibility: true, automation: 'granted' };
const skill = (language: 'zh' | 'en' = 'zh', edit?: (made: DemoDraft) => void): DemoSkill => ({
  id: 'desktop-steps-1', version: 1, summary: '在「销售明细」的 E2 填写 → 切换到「汇总」 → 另存副本「季度销售-副本.xlsx」',
  draft: draft(language, edit),
});

const text = () => document.body.textContent ?? '';
const select = () => document.querySelector('select') as HTMLSelectElement;
const say = (language: 'zh' | 'en', zh: string, en: string) => language === 'zh' ? zh : en;

beforeEach(() => {
  state.language = 'zh';
  session.currentSessionId = undefined;
  shell.calls.length = 0;
  shell.reply = { desktopAvailable: true, desktopReplayAccess: granted, desktopReplayWorkbooks: ['sales.xlsx'],
    desktopReplayProgress: 2 };
  shell.confirm.mockReset();
});
afterEach(cleanup);

async function openTrial(language: 'zh' | 'en', result?: DemoTrial) {
  state.language = language;
  if (result) shell.reply.desktopReplayTrial = result;
  const view = render(<DemoTrialPanel draft={draft(language)} conversationId="c" draftId="d1" desktop
    onBack={() => {}} onClose={() => {}} />);
  await screen.findByRole('option', { name: 'sales.xlsx' });
  fireEvent.change(select(), { target: { value: 'sales.xlsx' } });
  return view;
}

it.each([['zh', '试跑只在 Neo 复制出的副本上进行，你的原文件不会改动。', '用哪份工作簿', '开始试跑'],
  ['en', 'A trial works on a copy Neo makes. Your original file is not changed.', 'Which workbook', 'Start trial']] as const)(
  'offers the workbooks of the conversation folder before a trial (%s)', async (language, note, label, run) => {
    await openTrial(language);
    expect(text()).toContain(note);
    expect(text()).toContain(label);
    expect(text()).toContain('sales.xlsx');
    expect(screen.getByRole('button', { name: run })).toBeTruthy();
    // Nothing is asked until the user starts.
    expect(shell.calls.some(call => call.action === 'desktopReplayTrial')).toBe(false);
    expect(shell.calls.filter(call => call.action === 'desktopReplayAccess')
      .every(call => call.payload.request === undefined)).toBe(true);
  });

it.each([
  ['DEMO_NOT_READY', '请补齐草稿后再试。', 'Complete the draft first.'],
  ['DEMO_ISOLATION', 'Neo 无法创建或核实安全的工作簿副本。请检查磁盘空间和写入权限后重试。',
    'Neo could not create or verify a safe copy of this workbook. Check disk space and write access, then try again.'],
  ['DEMO_FILE', '请选择一份已保存的 .xlsx 工作簿。', 'Choose a saved .xlsx workbook.'],
  ['DEMO_PERMISSION', 'Neo 还没有控制 Excel 的权限，已在打开副本前停下。', 'Neo is not allowed to control Excel yet. Nothing was opened.'],
  ['DEMO_NAME_TAKEN', 'Excel 里已经开着同名的文件。请先关掉它，再试一次。', 'Excel already has a file with that name open. Close it and try again.'],
  ['DEMO_WINDOW', '副本窗口没有在 Excel 最前面，已停下。试的时候请不要切换窗口。', 'The copy is not the front window in Excel. It stopped there. Leave the windows as they are while it runs.'],
  ['DEMO_UNIDENTIFIED', 'Neo 认不出 Excel 当前显示的文件，已停下。请关掉其他工作簿窗口后重试。', 'Neo cannot tell which file Excel is showing. It stopped there. Close other workbook windows and try again.'],
  ['DEMO_LOST', 'Excel 没有及时回应，已停下。可以再试一次。', 'Excel did not answer in time. It stopped there. You can try again.'],
  ['DEMO_COPY_OPEN', '副本还开在 Excel 里，这次不算通过。请手动关掉它，再试一次。', 'The copy is still open in Excel, so this does not pass. Close it by hand and try again.'],
  ['DEMO_BUSY', '示范、试跑或执行还在进行，请等它结束。', 'A recording, trial or run is still going. Wait for it to finish.'],
  ['DEMO_UNAVAILABLE', '暂时无法执行，请关掉这个窗口再试。', 'Could not run right now. Close this window and try again.'],
  ['DEMO_VALUES', '请先填写本次使用的值。', 'Enter the values for this trial first.'],
] as const)('says why a trial stopped before the first step, in words (%s)', async (error, zh, en) => {
  for (const language of ['zh', 'en'] as const) {
    shell.reply.desktopReplayTrial = { passed: false, results: [], intercepted: 0, error };
    await openTrial(language);
    fireEvent.click(screen.getByRole('button', { name: say(language, '开始试跑', 'Start trial') }));
    await waitFor(() => expect(text()).toContain(say(language, zh, en)));
    expect(text()).not.toContain('DEMO_');
    expect(text()).not.toMatch(/neo-[0-9a-f]|\/Users|excel-replay/);
    expect(shell.calls.find(call => call.action === 'desktopReplayTrial')?.payload)
      .toEqual({ conversationId: 'c', draftId: 'd1', values: [[], [], []], workbook: 'sales.xlsx' });
    // A trial that did not pass offers no way to enable the skill.
    expect(screen.queryByRole('button', { name: say(language, '启用这份技能', 'Enable this skill') })).toBeNull();
    cleanup();
  }
});

it('shows what Neo read back from a passed trial, in both languages, and offers to enable the skill', async () => {
  for (const language of ['zh', 'en'] as const) {
    await openTrial(language, { ...passed(), results: [ok(1), ok(2), ok(3)] });
    fireEvent.click(screen.getByRole('button', { name: say(language, '开始试跑', 'Start trial') }));
    await screen.findByRole('button', { name: say(language, '启用这份技能', 'Enable this skill') });
    expect(screen.getByTestId('replay-summary').textContent).toBe(say(language,
      '列名一致 · 12 行 · 销售额（元）合计 400,000 · 原文件未改动',
      'Column names match · 12 rows · 销售额（元） totals 400,000 · Original file unchanged'));
    expect(text()).toContain(say(language, '试跑通过', 'Trial passed'));
    expect(text()).toContain(say(language, '已写入并保存', 'Written and saved'));
    expect(text()).toContain(say(language, '已切换工作表', 'Sheet selected'));
    expect(text()).toContain(say(language, '已另存副本', 'Copy saved'));
    fireEvent.click(screen.getByRole('button', { name: say(language, '启用这份技能', 'Enable this skill') }));
    expect(shell.confirm).toHaveBeenCalledWith(SKILL_CHANNELS.DRAFT_CONFIRM, 'd1');
    cleanup();
  }
});

it.each([
  ['window', '不在副本窗口，这一步没有做', '副本窗口没有在 Excel 最前面，已停下。试的时候请不要切换窗口。',
    'Not the copy’s window. This step was not done',
    'The copy is not the front window in Excel. It stopped there. Leave the windows as they are while it runs.'],
  ['nameTaken', '同名文件已存在，这一步没有做', 'Excel 里已经开着同名的文件。请先关掉它，再试一次。',
    'A file with that name already exists. This step was not done',
    'Excel already has a file with that name open. Close it and try again.'],
  ['unidentified', '认不出当前文件，这一步没有做', 'Neo 认不出 Excel 当前显示的文件，已停下。请关掉其他工作簿窗口后重试。',
    'Cannot tell which file is shown. This step was not done',
    'Neo cannot tell which file Excel is showing. It stopped there. Close other workbook windows and try again.'],
  ['touched', '副本被改动过，这一步没有做', '副本在两步之间被改动过，已停下。试的时候请不要改动 Neo 复制出的副本。',
    'The copy was changed. This step was not done',
    'The copy was changed between two steps. It stopped there. Leave the copy Neo made alone while it runs.'],
  ['lost', 'Excel 没有回应，这一步没有做', 'Excel 没有及时回应，已停下。可以再试一次。',
    'Excel did not answer. This step was not done', 'Excel did not answer in time. It stopped there. You can try again.'],
  ['permission', '没有控制 Excel 的权限，这一步没有做', '控制 Excel 的权限中途失效，已停下。请到系统设置的「自动化」里检查后再试。',
    'Not allowed to control Excel. This step was not done',
    'The permission to control Excel stopped halfway. Check Automation in System Settings and try again.'],
] as const)('names the step that stopped, says it was not done and what to do (%s)', async (verdict, zh, why, en, because) => {
  shell.reply.desktopReplayTrial = { passed: false, intercepted: 0, results: [ok(1), { step: 2, verdict }] };
  await openTrial('zh');
  fireEvent.click(screen.getByRole('button', { name: '开始试跑' }));
  await screen.findByText(zh);
  expect(text()).toContain('已停在第 2 步。');
  expect(screen.getByTestId('replay-reason').textContent).toBe(why);
  // The reason is said in words of the interface: no code, no path, no internal name.
  expect(text()).not.toContain('DEMO_');
  expect(text()).not.toMatch(/neo-[0-9a-f]|\/Users|excel-replay/);
  cleanup();
  state.language = 'en';
  render(<DemoTrialPanel draft={draft('en')} conversationId="c" draftId="d1" desktop onBack={() => {}} onClose={() => {}} />);
  await screen.findByRole('option', { name: 'sales.xlsx' });
  fireEvent.change(select(), { target: { value: 'sales.xlsx' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start trial' }));
  await screen.findByText(en);
  expect(text()).toContain('Stopped at step 2.');
  expect(screen.getByTestId('replay-reason').textContent).toBe(because);
  expect(text()).not.toContain('DEMO_');
  expect(text()).not.toMatch(/neo-[0-9a-f]|\/Users|excel-replay/);
});

it('says that Excel could not do a step, in words of the interface', async () => {
  shell.reply.desktopReplayTrial = { passed: false, intercepted: 0, results: [ok(1), { step: 2, verdict: 'failed' }] };
  await openTrial('zh');
  fireEvent.click(screen.getByRole('button', { name: '开始试跑' }));
  await screen.findByText('Excel 没能完成这一步，请检查副本窗口后重试。');
  expect(text()).toContain('已停在第 2 步。');
  expect(screen.queryByTestId('replay-reason')).toBeNull();
  cleanup();
  state.language = 'en';
  render(<DemoTrialPanel draft={draft('en')} conversationId="c" draftId="d1" desktop onBack={() => {}} onClose={() => {}} />);
  await screen.findByRole('option', { name: 'sales.xlsx' });
  fireEvent.change(select(), { target: { value: 'sales.xlsx' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start trial' }));
  await screen.findByText('Excel could not do this step. Check the copy window and try again.');
  expect(text()).toContain('Stopped at step 2.');
});

it('says what differs when the saved copy does not match', async () => {
  shell.reply.desktopReplayTrial = { passed: false, intercepted: 0, results: [ok(1), ok(2), { step: 3, verdict: 'mismatch' }],
    readback: { ...readback, passed: false, problems: ['headers', 'rows', 'cell'] } };
  await openTrial('zh');
  fireEvent.click(screen.getByRole('button', { name: '开始试跑' }));
  await screen.findByText('保存后的文件和预期对不上 · 列名变了 · 行数变了 · 有单元格和预期不一样');
  // A file that differs is not described as matching.
  expect(screen.getByTestId('replay-summary').textContent).not.toContain('列名一致');
});

it.each([['zh', '允许控制 Excel', '系统会问一次'], ['en', 'Allow Neo to control Excel', 'the system asks once']] as const)(
  'explains the access to Excel before asking for it (%s)', async (language, button, note) => {
    shell.reply.desktopReplayAccess = { accessibility: true, automation: 'undecided' };
    shell.reply.desktopReplayTrial = passed();
    await openTrial(language);
    expect(text()).toContain(note);
    expect(shell.calls.filter(call => call.action === 'desktopReplayAccess')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(shell.calls.filter(call => call.action === 'desktopReplayAccess')).toHaveLength(2));
    expect(shell.calls.filter(call => call.action === 'desktopReplayAccess')[1].payload).toEqual({ conversationId: 'c', request: true });
  });

it('tells where a refused access is turned on, in both languages', async () => {
  shell.reply.desktopReplayAccess = { accessibility: true, automation: 'denied' };
  await openTrial('zh');
  expect(screen.getByTestId('replay-access').textContent).toBe(
    '之前拒绝过这个权限。请打开 系统设置 › 隐私与安全性 › 自动化，在 Neo 下面打开 Excel，然后再试。');
  cleanup();
  await openTrial('en');
  expect(screen.getByTestId('replay-access').textContent).toBe(
    'This was refused before. Open System Settings › Privacy & Security › Automation, turn on Excel under Neo, then try again.');
});

it('asks for Accessibility first when Neo cannot see the window', async () => {
  shell.reply.desktopReplayAccess = { accessibility: false, automation: 'undecided' };
  await openTrial('zh');
  expect(screen.getByTestId('replay-access').textContent).toContain('Neo 需要辅助功能权限');
  fireEvent.click(screen.getByRole('button', { name: '允许访问辅助功能' }));
  await waitFor(() => expect(shell.calls.map(call => call.action)).toContain('desktopAllow'));
});

it('tells which condition a desktop draft is missing', async () => {
  const made = draft();
  expect(demoReadiness(made)).toEqual({ missing: [], trialReady: true });
  shell.reply.demoRead = { draft: made };
  const view = render(<DemoDraftEditor conversationId="c" draftId="d1" desktop onClose={() => {}} />);
  await screen.findByText('步骤已齐，可以换一份工作簿试跑。');
  expect(screen.getByRole('button', { name: '换份样例试试' })).toBeTruthy();
  view.unmount();
  shell.reply.demoRead = { draft: draft('zh', d => { d.steps.splice(2, 1); }) };
  render(<DemoDraftEditor conversationId="c" draftId="d2" desktop onClose={() => {}} />);
  await screen.findByText('还有 1 项待选，补齐后才能试跑 · 最后一步需要是另存副本');
  cleanup();
  shell.reply.demoRead = { draft: draft('zh', d => { d.steps[0].value!.candidate = '=85'; }) };
  render(<DemoDraftEditor conversationId="c" draftId="d3" desktop onClose={() => {}} />);
  await screen.findByText('还有 1 项待选，补齐后才能试跑 · 第 1 步要写入的内容以 = 开头，请换成普通文字');
  expect(screen.getByTestId('demo-readiness').textContent).not.toContain('暂未开放');
  cleanup();
  shell.reply.demoRead = { draft: draft('zh', d => { d.steps[0].value!.candidate = '+85'; }) };
  render(<DemoDraftEditor conversationId="c" draftId="d4" desktop onClose={() => {}} />);
  await screen.findByText('还有 1 项待选，补齐后才能试跑 · 第 1 步的内容可能会被当作公式，请换成普通文字');
});

it.each([
  ['zh', '有操作没录下来，不能试跑或启用。请丢弃后重新示范一次。', '换份样例试试', '待选'],
  ['en', 'Some actions were not recorded, so these steps cannot be tried or enabled. Discard them and show the steps again.', 'Try another sample', 'choices left'],
] as const)('shows the recording-gaps reason instead of choices left and disables trial (%s)', async (language, message, tryBtn, choicesLeft) => {
  state.language = language;
  const gapped = draft(language, d => { d.hasGaps = true; });
  expect(demoReadiness(gapped)).toEqual({ missing: [{ gaps: true }], trialReady: false });
  shell.reply.demoRead = { draft: gapped };
  render(<DemoDraftEditor conversationId="c" draftId="d-gap" desktop onClose={() => {}} />);
  await screen.findByText(message);
  expect(screen.getByTestId('demo-readiness').textContent).toBe(message);
  expect(screen.getByTestId('demo-readiness').textContent).not.toContain(choicesLeft);
  expect((screen.getByRole('button', { name: tryBtn }) as HTMLButtonElement).disabled).toBe(true);
});

it.each([
  ['zh', '有操作没录下来，不能试跑或启用。请丢弃后重新示范一次。'],
  ['en', 'Some actions were not recorded, so these steps cannot be tried or enabled. Discard them and show the steps again.'],
] as const)('shows the recording-gaps warning on the stopped recording card (%s)', async (language, message) => {
  state.language = language;
  session.currentSessionId = 'c';
  useDesktopDemoStore.setState({ session: 'c' });
  shell.reply.desktopState = {
    state: 'stopped',
    recordingId: '00000000-0000-4000-8000-000000000009',
    reason: 'done',
    source,
    steps: shown,
    gaps: ['unknown-address'],
    remainingMs: 0,
  };
  render(<DesktopDemoCard />);
  expect((await screen.findByTestId('desktop-demo-gaps')).textContent).toBe(message);
  useDesktopDemoStore.setState({ session: undefined });
});

const run = (status: DemoRunState['status'], extra: Record<string, unknown> = {}): DemoRunState =>
  ({ id: 'r1', skill: 'desktop-steps-1', started: 1, step: 1, status, ...extra });

async function openRun(language: 'zh' | 'en' = 'zh', skills: DemoSkill[] = [skill(language)]) {
  state.language = language;
  Object.assign(shell.reply, { desktopReplaySkills: skills, desktopReplayState: null });
  const view = render(<DesktopRunDialog conversationId="c" onClose={() => {}} />);
  await waitFor(() => expect(shell.calls.some(call => call.action === 'desktopReplaySkills')).toBe(true));
  await screen.findByRole('option', { name: 'sales.xlsx' });
  fireEvent.change(select(), { target: { value: 'sales.xlsx' } });
  return view;
}
const startButton = (language: 'zh' | 'en') => screen.getByRole('button', { name: say(language, '开始执行', 'Start') });

it('prefills the recorded name of the copy, or a dated name when the folder has it', async () => {
  await openRun();
  expect(screen.getByDisplayValue('季度销售-副本.xlsx')).toBeTruthy();
  expect(text()).toContain('Neo 会复制这份工作簿，在副本上照做每一步，再读一遍副本核对。原文件不会改动。');
  cleanup();
  // The recorded name is already in the folder: the same name with the date.
  shell.reply.desktopReplayWorkbooks = ['季度销售-副本.xlsx'];
  state.language = 'en';
  render(<DesktopRunDialog conversationId="c" onClose={() => {}} />);
  await screen.findByRole('option', { name: '季度销售-副本.xlsx' });
  // The name is filled once the skill's steps arrive, which may be after the folder listing.
  await waitFor(() => expect(String((screen.getByLabelText('Result file name') as HTMLInputElement).value))
    .toMatch(/^季度销售-副本 \d{4}-\d{2}-\d{2}\.xlsx$/));
});

it('asks once for each value marked ask', async () => {
  await openRun('zh', [skill('zh', made => { made.steps[0].value!.source = 'ask'; })]);
  // The step already says what is filled in; the field is named once, as the value of this run.
  const answer = screen.getByLabelText('这次填写');
  expect((answer as HTMLInputElement).value).toBe('');
  expect(screen.getAllByText('在「销售明细」的 E2 填写')).toHaveLength(1);
  fireEvent.change(answer, { target: { value: '96' } });
  expect(startButton('zh')).toBeTruthy();
  fireEvent.click(startButton('zh'));
  await waitFor(() => expect(shell.calls.some(call => call.action === 'desktopReplayRun')).toBe(true));
  expect(shell.calls.find(call => call.action === 'desktopReplayRun')?.payload).toEqual({ conversationId: 'c',
    skill: 'desktop-steps-1', values: [['96'], [], []], workbook: 'sales.xlsx', outputName: '季度销售-副本.xlsx' });
});

it('follows a run step by step, stops on request and reports the file it made', async () => {
  shell.reply.desktopReplayRun = run('running');
  await openRun('zh');
  fireEvent.click(startButton('zh'));
  await screen.findByText('正在做第 1 步');
  shell.reply.desktopReplayState = run('running', { step: 2 });
  await screen.findByText('正在做第 2 步');
  // Nothing can be closed while Excel is in hand.
  expect(screen.getByRole('button', { name: '停止' })).toBeTruthy();
  shell.reply.desktopReplayStop = run('running', { step: 2 });
  fireEvent.click(screen.getByRole('button', { name: '停止' }));
  await screen.findByText('正在收尾，请稍等。');
  expect(shell.calls.find(call => call.action === 'desktopReplayStop')?.payload).toEqual({ conversationId: 'c' });
  shell.reply.desktopReplayState = run('completed', { step: 3, file: '季度销售-副本.xlsx', result: passed() });
  await screen.findByText('已生成 季度销售-副本.xlsx');
  fireEvent.click(screen.getByRole('button', { name: '在文件夹中显示' }));
  expect(shell.reveal).toHaveBeenCalledWith(IPC_DOMAINS.WORKSPACE, 'showItemInFolder', { filePath: '/reports/季度销售-副本.xlsx' });
  expect(screen.getByTestId('replay-summary').textContent).toBe('列名一致 · 12 行 · 销售额（元）合计 400,000 · 原文件未改动');
  expect(screen.getAllByRole('button', { name: '关闭' }).length).toBeGreaterThan(0);
});

it.each(['zh', 'en'] as const)('distinguishes isolation, open and destination failures in %s', async language => {
  for (const [error, zh, en] of [
    ['DEMO_ISOLATION', '无法创建或核实安全的工作簿副本', 'could not create or verify a safe copy'],
    ['DEMO_NAME_TAKEN', 'Excel 里已经开着同名的文件', 'Excel already has a file with that name open'],
    ['DEMO_OUTPUT_EXISTS', '对话文件夹里已经有这个名字的文件', 'The conversation folder already has a file'],
  ]) {
    shell.reply.desktopReplayRun = error === 'DEMO_OUTPUT_EXISTS' ? { error } :
      run('failed', { result: { passed: false, results: [], error } });
    await openRun(language);
    fireEvent.click(startButton(language));
    await waitFor(() => expect(text()).toContain(language === 'zh' ? zh : en));
    cleanup();
  }
});
it.each(['zh', 'en'] as const)('reports the correct stop reason in a manual run in %s', async language => {
  for (const [verdict, zh, en] of [
    ['unidentified', '认不出 Excel 当前显示的文件', 'cannot tell which file Excel is showing'],
    ['touched', '副本在两步之间被改动过', 'The copy was changed between two steps'],
    ['window', '副本窗口', 'not the front window'],
  ] as const) {
    shell.reply.desktopReplayRun = run('failed', { step: 2, result: { passed: false, intercepted: 0,
      results: [ok(1), { step: 2, verdict }] } });
    await openRun(language);
    fireEvent.click(startButton(language));
    await waitFor(() => expect(text()).toContain(language === 'zh' ? zh : en));
    expect(text()).not.toContain('DEMO_');
    cleanup();
  }
});
it('says why a run did not deliver, in both languages', async () => {
  shell.reply.desktopReplayRun = run('running');
  await openRun('zh');
  fireEvent.click(startButton('zh'));
  await screen.findByText('正在做第 1 步');
  shell.reply.desktopReplayState = run('failed', { step: 3, result: { passed: false, intercepted: 0,
    results: [ok(1), ok(2), { step: 3, verdict: 'nameTaken' }] } });
  await screen.findByText('对话文件夹里已经有这个名字的文件，请换一个名字。');
  expect(text()).toContain('没有生成文件');
  expect(text()).toContain('同名文件已存在，这一步没有做');
  expect(text()).not.toContain('DEMO_');
  cleanup();
  shell.reply.desktopReplayRun = { error: 'DEMO_CHANGED' };
  await openRun('en');
  fireEvent.click(startButton('en'));
  await screen.findByText('The steps have changed. Record them again.');
});

it('follows a run that is already going instead of starting another', async () => {
  Object.assign(shell.reply, { desktopReplaySkills: [skill()], desktopReplayState: run('running', { step: 3 }),
    desktopReplayProgress: 3 });
  render(<DesktopRunDialog conversationId="c" onClose={() => {}} />);
  await screen.findByText('正在做第 3 步');
  expect(screen.queryByRole('button', { name: '开始执行' })).toBeNull();
});

it('offers running learned Excel steps from the + menu only once a skill is enabled, and opens the run dialog', async () => {
  session.currentSessionId = 'c1';
  shell.reply.desktopReplaySkills = [];
  render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={vi.fn()} />);
  const more = screen.getByRole('button', { name: '更多输入选项' });
  await act(async () => { fireEvent.click(more); });
  await waitFor(() => expect(screen.getByTestId('input-add-desktop-demo')).toBeTruthy());
  expect(screen.queryByTestId('input-add-desktop-run')).toBeNull();
  fireEvent.click(more);
  // An Excel skill was enabled in this conversation.
  Object.assign(shell.reply, { desktopReplaySkills: [skill()], desktopReplayState: null });
  await act(async () => { fireEvent.click(more); });
  await waitFor(() => expect(screen.getByTestId('input-add-desktop-run')).toBeTruthy());
  expect(screen.getByTestId('input-add-desktop-run').textContent).toBe('照学过的步骤做（Excel）');
  fireEvent.click(screen.getByTestId('input-add-desktop-run'));
  await screen.findByTestId('desktop-run');
  expect(screen.getByTestId('desktop-run').textContent).toContain('用哪份工作簿');
  // Without a conversation there is no folder to read a workbook from, so the entry stays away.
  const asked = shell.calls.filter(call => call.action === 'desktopReplaySkills').length;
  expect(asked).toBeGreaterThanOrEqual(2);
  cleanup();
  // Without a conversation there is no folder to read a workbook from, so the entry stays away.
  session.currentSessionId = undefined;
  render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '更多输入选项' })); });
  await waitFor(() => expect(screen.getByTestId('input-add-desktop-demo')).toBeTruthy());
  expect(screen.queryByTestId('input-add-desktop-run')).toBeNull();
  expect(shell.calls.filter(call => call.action === 'desktopReplaySkills')).toHaveLength(asked);
});

it('names the + menu entry in English as well', async () => {
  state.language = 'en';
  session.currentSessionId = 'c1';
  shell.reply.desktopReplaySkills = [skill('en')];
  render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={vi.fn()} />);
  await act(async () => { fireEvent.click(document.querySelector('[aria-label="More input options"]')!); });
  await waitFor(() => expect(screen.getByTestId('input-add-desktop-run').textContent).toBe('Run learned steps (Excel)'));
});
