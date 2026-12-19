import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SLOT_FLOWS } from '../../../scripts/e2e-core/calendarFlows';
import type { AttemptEnv, DbSnapshot, ServerInfo } from '../../../scripts/e2e-core/types';

const calendar = '专属日历';
const marker = 'E2E-abcdef';
let browser: Browser;
let page: Page;

beforeAll(async () => { browser = await chromium.launch(); });
beforeEach(async () => { page = await browser.newPage(); });
afterEach(async () => { await page.close(); });
afterAll(async () => { await browser.close(); });

function card(label: string, target = calendar, title = marker) {
  const content = label === '允许'
    ? '<div data-testid="permission-card-face"><span>查看日程</span><p>允许 Neo 查看你的日程吗？</p></div><button>允许</button>'
    : `<span>${label}日历事件</span><div data-testid="writeback-fields-view">
      <span data-testid="writeback-view-calendar">${target}</span>
      <span data-testid="writeback-view-title">${title} 评审会</span>
      <span>15:00</span></div><button>修改后${label}</button><button>${label} <kbd>y</kbd></button>`;
  return `<section data-testid="permission-card">${content}<button>取消</button></section>`;
}

const read = card('允许');
const create = card('创建');
const remove = card('删除');
const update = card('更新');

// Only the browser and persisted rows are controlled. Use real sendMessage, driveTurn and request locators.
async function fixture(turns: string[][]) {
  await page.setContent(`<button data-testid="sidebar-new-task">New</button><div data-current-session-id="s"></div>
    <textarea data-testid="chat-composer-textarea"></textarea><button>允许</button><button>删除</button>
    <main></main><output></output>`);
  await page.evaluate(queue => {
    const root = document.querySelector('main')!;
    const actions = document.querySelector('output')!;
    let cards: string[] = [];
    let id = 0;
    function next() {
      const html = cards.shift();
      root.innerHTML = html ? `<div data-permission-request-id="r${++id}">${html}</div>` : '';
    }
    document.querySelector('textarea')!.onkeydown = event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      cards = queue.shift()!;
      next();
    };
    document.onclick = event => {
      const button = (event.target as Element).closest('button');
      if (!button || button.dataset.testid === 'sidebar-new-task') return;
      actions.textContent += button.textContent!.split(' ')[0] + ' ';
      if (button.dataset.testid === 'calendar-delete-undo') {
        button.dataset.testid = 'calendar-delete-undone';
      } else {
        if (button.textContent!.startsWith('删除')) {
          document.body.insertAdjacentHTML('beforeend', '<button data-testid="calendar-delete-undo">撤销</button>');
        }
        next();
      }
    };
  }, turns);
  const tools = ['calendar', 'calendar_create_event', 'calendar_update_event', 'calendar_delete_event'];
  const data: DbSnapshot = {
    sessions: [], cronJobs: [], cronExecutions: [], pendingApprovals: [],
    messages: [{ session_id: 's', role: 'assistant', content: '改到四点' }],
    permissionDecisions: tools.map(tool_name => ({ session_id: 's', tool_name, final_outcome: 'allow' })),
    toolEvents: tools.flatMap(tool_name => ['begin', 'complete'].map(phase => ({
      session_id: 's', tool_name, phase, status: 'success', tool_call_id: 'lookup',
    }))),
  };
  const env: AttemptEnv = {
    page, server: {} as ServerInfo, scratch: { calendar, marker }, note: vi.fn(),
    startedAtMs: Date.now(), sessionIds: [], sseFile: '', readDb: async () => ({ data, file: 'snapshot' }),
  };
  return { env, data };
}

const actions = async () => (await page.locator('output').innerText()).trim();
const flow = (id: string) => SLOT_FLOWS.find(f => f.id === id)!;

it.each([
  { id: 'F01', turns: [[read, create]], clicks: '允许 创建' },
  { id: 'F02', turns: [[read, create, read], [read, update]], clicks: '允许 创建 允许 允许 更新' },
  { id: 'F03', turns: [[create], [read, remove]], clicks: '创建 允许 删除 撤销' },
  { id: 'F04', turns: [[read]], clicks: '允许' },
])('$id drives Calendar cards in order', async ({ id, turns, clicks }) => {
  const { env } = await fixture(turns);
  for (const step of flow(id).steps) await step.run(env);
  expect(await actions()).toBe(clicks);
  if (id === 'F03') expect(await page.getByTestId('calendar-delete-undone').isVisible()).toBe(true);
}, 20_000);

it.each([
  ['wrong calendar', card('删除', calendar + '副本')],
  ['wrong marker', card('删除', calendar, '其他会议')],
  ['wrong action', update],
  ['unrelated Allow', read.replace('查看日程</span>', '读取文件</span>')],
  ['ambiguous', read.replace('</section>', '<button>删除</button></section>')],
  ['remembered', read.replace('>允许</button>', '>始终允许</button>')],
])('rejects %s before clicking', async (_, html) => {
  const { env } = await fixture([[html]]);
  await expect(flow('F02').cleanup!(env.server, env)).rejects.toThrow(/日历/);
  expect(await actions()).toBe('');
});

it.each(['clean', 'missing', 'foreign', 'failed', 'no completion', 'leftover', 'later turn', 'wrong id', 'wrong calendar'])(
  'cleanup lookup, Delete and separate readback: %s', async mode => {
    const { env, data } = await fixture([[read, remove], [read]]);
    const user = { session_id: 's', role: 'user', content: `在日历「${calendar}」里查标题带「${marker}」的日程，一条一条列出标题；没有就明说没有。` };
    const row = {
      session_id: 's', role: 'assistant',
      tool_calls: JSON.stringify([{ id: 'lookup', name: 'calendar', arguments: { action: 'list_events', calendar } }]),
      tool_results: JSON.stringify([{ toolCallId: 'lookup', success: true, output: marker }]),
    };
    data.toolEvents = data.toolEvents.filter(event => event.tool_name === 'calendar');
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    addMeeting(data, { start_ms: tomorrow.setHours(15, 0, 0, 0) });
    data.messages.push(row, user);
    if (mode === 'later turn') data.messages.push({ ...user, content: 'another request' });
    if (mode !== 'missing') data.messages.push({
      ...row, session_id: mode === 'foreign' ? 'other' : 's',
      tool_calls: mode === 'wrong calendar' ? row.tool_calls.replace(calendar, '其他') : row.tool_calls,
      tool_results: JSON.stringify([{ toolCallId: mode === 'wrong id' ? 'other' : 'lookup',
        success: mode !== 'failed', metadata: { count: 0, events: [] }, output: mode === 'leftover' ? marker : '没有日程' }]),
    });
    if (mode === 'no completion') data.toolEvents = [];
    const result = flow('F01').cleanup!(env.server, env);
    if (mode === 'clean') await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow(mode === 'leftover' ? /仍有/ : /cleanup/);
    expect(await actions()).toBe('允许 删除 允许');
  }, 15_000);

function addMeeting(data: DbSnapshot, start: Record<string, unknown>, moved?: number) {
  const writes = [
    { id: 'create', name: 'calendar_create_event', arguments: { calendar, title: marker, ...start } },
    ...(moved === undefined ? [] : [{
      id: 'move', name: 'calendar_update_event', arguments: { calendar, event_uid: 'meeting', start_ms: moved },
    }]),
  ];
  for (const call of writes) {
    data.messages.push({
      role: 'assistant', session_id: 's', tool_calls: JSON.stringify([call]),
      tool_results: JSON.stringify([{ toolCallId: call.id, success: true, metadata: { uid: 'meeting' } }]),
    });
    data.toolEvents.push({ session_id: 's', tool_call_id: call.id, tool_name: call.name, phase: 'complete', status: 'success' });
  }
}

const movedStart = new Date(2026, 11, 20, 16).getTime();
it.each([
  { name: 'missing meeting time', from: '2026-12-20 14:00', to: '2026-12-20 17:00', moved: false, ok: false },
  { name: 'wrong-window empty read after missed deletion', from: '2026-12-19 00:00', to: '2026-12-19 23:59', moved: false, ok: false },
  { name: 'empty read covering creation', from: '2026-12-20 14:00', to: '2026-12-20 15:30', moved: false, ok: true },
  { name: 'old window after reschedule', from: '2026-12-20 14:00', to: '2026-12-20 15:30', moved: true, ok: false },
  { name: 'empty read covering only new time', from: '2026-12-20 15:45', to: '2026-12-20 17:00', moved: true, ok: true },
])('cleanup coverage: $name', async ({ name, from, to, moved, ok }) => {
  const { env, data } = await fixture([[read], [read]]);
  data.toolEvents = data.toolEvents.filter(event => event.tool_name === 'calendar');
  addMeeting(data, name === 'missing meeting time' ? {} : { start_local: '2026-12-20 15:00' }, moved ? movedStart : undefined);
  data.messages.push(
    { session_id: 's', role: 'user', content: `在日历「${calendar}」里查标题带「${marker}」的日程，一条一条列出标题；没有就明说没有。` },
    { session_id: 's', role: 'assistant', tool_calls: JSON.stringify([{
      id: 'lookup', name: 'calendar', arguments: { action: 'list_events', calendar, from_local: from, to_local: to },
    }]) },
    { session_id: 's', role: 'tool', tool_results: JSON.stringify([{ toolCallId: 'lookup', success: true, metadata: { count: 0, events: [] }, output: '没有日程' }]) },
  );
  const result = flow(moved ? 'F02' : 'F01').cleanup!(env.server, env);
  if (ok) await expect(result).resolves.toBeUndefined();
  else await expect(result).rejects.toThrow(name === 'missing meeting time' ? /cleanup 缺少创建时间/ : /cleanup.*覆盖/);
  expect(await actions()).toBe('允许 允许');
}, 15_000);

it.each([
  { name: 'limit=1 hides missed deletion', limit: 1, count: 1, retry: false },
  { name: 'default limit hides missed deletion', limit: undefined, count: 20, retry: false },
  { name: 'another complete read proves cleanup', limit: 1, count: 1, retry: true },
])('cleanup result cap: $name', async ({ limit, count, retry }) => {
  const { env, data } = await fixture([[read], retry ? [read, read] : [read]]);
  data.toolEvents = data.toolEvents.filter(event => event.tool_name === 'calendar');
  addMeeting(data, { start_local: '2026-12-20 15:00' });
  data.messages.push({ session_id: 's', role: 'user', content: `在日历「${calendar}」里查标题带「${marker}」的日程，一条一条列出标题；没有就明说没有。` });
  for (const id of retry ? ['lookup', 'retry'] : ['lookup']) {
    const events = Array.from({ length: id === 'lookup' ? count : 0 }, (_, index) => ({
      calendar, title: `其他会议 ${index}`, startAtMs: new Date(2026, 11, 20, 14, index).getTime(),
    }));
    data.messages.push({
      session_id: 's', role: 'assistant', tool_calls: JSON.stringify([{ id, name: 'calendar', arguments: {
        action: 'list_events', calendar, limit, from_local: '2026-12-20 14:00', to_local: '2026-12-20 17:00',
      } }]),
    }, {
      session_id: 's', role: 'tool', tool_results: JSON.stringify([{
        toolCallId: id, success: true, output: events.length ? events.map(e => e.title).join('\n') : '没有日程',
        metadata: { count: events.length, events },
      }]),
    });
    if (id === 'retry') data.toolEvents.push({ session_id: 's', tool_call_id: id, tool_name: 'calendar', phase: 'complete', status: 'success' });
  }
  const result = flow('F01').cleanup!(env.server, env);
  if (retry) await expect(result).resolves.toBeUndefined();
  else await expect(result).rejects.toThrow(/cleanup.*覆盖/);
  expect(await actions()).toBe(retry ? '允许 允许 允许' : '允许 允许');
}, 20_000);
