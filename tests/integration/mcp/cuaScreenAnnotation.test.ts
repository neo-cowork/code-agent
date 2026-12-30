import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildComputerUseBlock, buildRuntimeModeBlock } from '../../../src/host/agent/messageHandling/contextBuilder';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { resetCuaBudget } from '../../../src/host/mcp/cuaTrajectoryBudget';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';
import { activate } from '../../../src/host/plugins/builtin/computerUse';
import { settleScreenAnnotation } from '../../../src/host/plugins/builtin/computerUse/screenAnnotationBridge';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { resolveBackgroundRunCompletion } from '../../../src/host/task/backgroundRunFinish';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import {
  CUA_OBSERVATION_TTL_MS,
  SCREEN_ANNOTATION_FRONT_POLL_MS,
  SCREEN_ANNOTATION_FRONT_WAIT_MS,
} from '../../../src/shared/constants/cuaSensitiveStep';
import type { ToolModule } from '../../../src/host/protocol/tools';
import { ToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import { getDeferredToolsSummary } from '../../../src/host/tools/dispatch/toolDefinitions';
import { getProtocolToolSchemas, registerProtocolTool, unregisterProtocolTool } from '../../../src/host/tools/protocolToolRegistration';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const windowArgs = { pid: 42, window_id: 7 };
const windowRecord = {
  ...windowArgs, app_name: 'Notes', is_on_screen: true, on_current_space: true, z_index: 4,
  bounds: { x: 20, y: 40, width: 200, height: 100 },
};
const signIn = { x: 10, y: 40, width: 80, height: 24 };
const toolsMenu = { x: 300, y: 0, width: 48, height: 24 };
const inputTools = /^(click|double_click|right_click|set_value|type_text|press_key|hotkey|scroll|drag|launch_app)$/;

describe('native point_on_screen through ToolExecutor and stdio', () => {
  const client = getMCPClient();
  const sessionId = 'raw-annotation';
  const options = { sessionId, runId: 'annotation-run', agentId: 'desktop-agent' };
  const registered: string[] = [];
  let dir: string;
  let log: string;
  let executor: ToolExecutor;
  let annotations: unknown[];
  let expectedInput: string[];

  beforeEach(async () => {
    dir = mkdtempSync(resolve(tmpdir(), 'neo-cua-annotation-'));
    log = resolve(dir, 'driver.jsonl');
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', undefined);
    vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', resolve(dir, 'computer-use.lock'));
    client.addServer({
      name: CUA_DRIVER_SERVER_NAME, type: 'stdio', command: process.execPath,
      args: [resolve(__dirname, '../../fixtures/mcp/fake-cua-driver.mjs')],
      env: { FAKE_CUA_DRIVER_JSONL: log, FAKE_CUA_DRIVER_STATE_FILE: resolve(dir, 'state.json') },
      enabled: true, lazyLoad: false,
    });
    expect(await client.ensureConnected(CUA_DRIVER_SERVER_NAME)).toBe(true);
    executor = new ToolExecutor({ requestPermission: vi.fn(async () => true), workingDirectory: dir });
    annotations = [];
    expectedInput = [];
  });

  afterEach(async () => {
    try {
      const raw = existsSync(log) ? readFileSync(log, 'utf8') : '';
      expect(calls().filter((name) => inputTools.test(name))).toEqual(expectedInput);
      if (process.env.CUA_ANNOTATION_TEST_TRACE === '1') console.info(raw);
    } finally {
      for (const tool of registered.splice(0)) unregisterProtocolTool(tool);
      await client.removeServer(CUA_DRIVER_SERVER_NAME);
      resetCuaBudget(sessionId);
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(dir, { force: true, recursive: true });
    }
  });

  async function install() {
    const registerToolModule = (module: ToolModule) => {
      registerProtocolTool(module.schema, async () => module);
      registered.push(module.schema.name);
    };
    await activate({ registerToolModule, log: vi.fn() } as unknown as Parameters<typeof activate>[0]);
  }

  function state(value: Record<string, unknown>) {
    writeFileSync(resolve(dir, 'state.json'), JSON.stringify(value));
  }

  async function look() {
    expect(await executor.execute('mcp__cua-driver__get_window_state', { ...windowArgs, capture_mode: 'som' }, options))
      .toMatchObject({ success: true });
  }

  function point(
    elementIndex = 2,
    owner = options,
    instruction = 'Click Sign in.',
    abortSignal?: AbortSignal,
    shown = true,
    beforeAck?: () => Promise<unknown> | void,
  ) {
    return executor.execute('point_on_screen', { ...windowArgs, element_index: elementIndex, instruction }, {
      ...owner,
      abortSignal,
      emitEvent(type, data) {
        if (type !== 'screen_annotation') return;
        annotations.push(data);
        if (process.env.CUA_ANNOTATION_TEST_TRACE === '1') console.info(JSON.stringify({ type, data }));
        const id = (data as Extract<AgentEvent, { type: 'screen_annotation' }>['data']).id;
        const pending = beforeAck?.();
        if (pending && typeof pending.then === 'function') {
          void pending.finally(() => settleScreenAnnotation(id, shown));
        } else {
          settleScreenAnnotation(id, shown);
        }
      },
    });
  }

  function finish(result: Awaited<ReturnType<typeof point>>) {
    const messages: Message[] = [
      { id: 'u', role: 'user', content: 'Show me the control.', timestamp: 1 },
      { id: 'a', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'p', name: 'point_on_screen', arguments: {} }] },
      { id: 'r', role: 'tool', content: '', timestamp: 3, toolResults: [{
        toolCallId: 'p', success: result.success, error: result.error, metadata: result.metadata, output: result.output,
      }] },
      { id: 'last', role: 'assistant', content: 'I did not click.', timestamp: 4 },
    ];
    return resolveBackgroundRunCompletion({ getMessages: () => messages } as AgentOrchestrator, new Set(), undefined);
  }

  function calls(): string[] {
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).toolName);
  }

  it('emits the native Sign in frame from the authorized look', async () => {
    await install();
    await look();
    const result = await point();
    expect(result).toMatchObject({ success: true });
    const completion = finish(result);
    expect(completion.type).toBe('task_completed');
    expect(completion.data.sensitiveStepReport).toBeUndefined();
    expect(annotations).toEqual([{
      phase: 'show', id: expect.any(String), ...signIn, caption: 'Click Sign in.', durationMs: 5000,
    }]);
    expect(calls()).toEqual(['list_apps', 'get_window_state', 'list_windows', 'list_apps']);
  });

  it('reports the observed Sign in button in screen coordinates when the mark is not shown', async () => {
    await install();
    await look();
    const result = await point(2, options, 'Click Sign in.', undefined, false);
    expect(annotations).toEqual([expect.objectContaining(signIn)]);
    expect(result).toMatchObject({ success: false, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' } });
    expect(result.error).toContain('The mark was not shown.');
    expect(result.error).toContain('untrusted screen text');
    expect(result.error).toContain('"Sign in"');
    expect(finish(result).data.sensitiveStepReport).toBe('The mark did not appear on your screen. Find “Sign in” in the upper left of the window and click it yourself. Neo did not click or move the mouse.');
    expect(result.error).toContain('upper left of the window');
    expect(result.error).toContain('Give only this location in the task result and reply: upper left of the window.');
    expect(result.error).toContain(`Screen coordinates: ${JSON.stringify(signIn)}`);
    expect(result.error).toMatch(/do not add the window origin/i);
    // The window origin must not be added to the frame a second time.
    const numbers = result.error?.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(numbers).toEqual([10, 40, 80, 24]);
    expect(calls()).toEqual(['list_apps', 'get_window_state', 'list_windows', 'list_apps']);
  });

  it('names the menu title in the menu bar without a window-relative position when the mark is not shown', async () => {
    await install();
    state(menuState());
    await look();
    const result = await point(3, options, 'Click Tools, then Crop', undefined, false);
    expect(annotations).toEqual([expect.objectContaining(toolsMenu)]);
    expect(result).toMatchObject({ success: false, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' } });
    expect(result.error).toContain('The mark was not shown.');
    expect(result.error).toContain('untrusted screen text');
    expect(finish(result).data.sensitiveStepReport).toBe('The mark did not appear on your screen. Open “Tools” in the menu bar at the top of the screen and find the item inside. Neo did not click or move the mouse.');
    expect(result.error).toContain('"Tools"');
    expect(result.error).toMatch(/menu bar at the top of the screen/i);
    expect(result.error).toMatch(/inside that menu/i);
    expect(result.error).toContain(`Screen coordinates: ${JSON.stringify(toolsMenu)}`);
    expect(result.error).toMatch(/do not add the window origin/i);
    expect(result.error).not.toMatch(/of the window|upper |lower |left|right/i);
    expect(result.error?.match(/-?\d+(?:\.\d+)?/g)?.map(Number)).toEqual([300, 0, 48, 24]);
  });

  it('withholds name, position and numbers if the look expires, is replaced, or is acted on while waiting', async () => {
    await install();
    await look();
    const expired = await point(2, options, 'Click Sign in.', undefined, false, () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CUA_OBSERVATION_TTL_MS + 1);
    });
    expect(annotations).toEqual([expect.objectContaining(signIn)]);
    expect(expired).toMatchObject({ success: false, error: expect.stringMatching(/The mark was not shown\..*look at the window again/i) });
    expect(finish(expired).data.sensitiveStepReport).toBe('The mark did not appear on your screen.');
    expect(expired.error).not.toMatch(/\d|Sign in|left|right|upper|lower|coordinates/i);
  });

  it('withholds name, position and numbers if a newer look replaces the observation while waiting', async () => {
    await install();
    await look();
    const result = await point(2, options, 'Click Sign in.', undefined, false, () =>
      executor.execute('mcp__cua-driver__get_window_state', { ...windowArgs, capture_mode: 'som' }, options),
    );
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/The mark was not shown\..*look at the window again/i) });
    expect(result.error).not.toMatch(/\d|Sign in|left|right|upper|lower|coordinates/i);
  });

  it('withholds name, position and numbers if Neo acts on the window while waiting', async () => {
    await install();
    await look();
    const result = await point(2, options, 'Click Sign in.', undefined, false, () =>
      executor.execute('mcp__cua-driver__click', { ...windowArgs, element_index: 2 }, options),
    );
    expectedInput = ['click'];
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/The mark was not shown\..*look at the window again/i) });
    expect(result.error).not.toMatch(/\d|Sign in|left|right|upper|lower|coordinates/i);
  });

  it('never leaks a text field value, a secure field label, or an overlong label when the mark is not shown', async () => {
    await install();
    state({
      elements: [
        { element_index: 2, role: 'AXTextField', value: 'private field', frame: { x: 170, y: 100, w: 30, h: 20 } },
        { element_index: 3, role: 'AXSecureTextField', label: 'Master Password', value: 's3cr3t', frame: { x: 170, y: 100, w: 30, h: 20 } },
        { element_index: 4, role: 'AXButton', label: 'x'.repeat(129), frame: { x: 170, y: 100, w: 30, h: 20 } },
        { element_index: 5, role: 'AXTextField', label: 'copied value', value: 'copied value', frame: { x: 170, y: 100, w: 30, h: 20 } },
        { element_index: 6, role: 'AXTextArea', label: 'draft body', frame: { x: 170, y: 100, w: 30, h: 20 } },
        { element_index: 7, role: 'AXSearchField', label: 'query secret', frame: { x: 170, y: 100, w: 30, h: 20 } },
        { element_index: 8, role: 'AXComboBox', label: 'typed combo', frame: { x: 170, y: 100, w: 30, h: 20 } },
      ],
    });
    await look();
    const field = await point(2, options, 'Click field', undefined, false);
    expect(field.error).toContain('"AXTextField"');
    expect(field.error).toContain('lower right of the window');
    expect(field.error).not.toMatch(/private field|Click field/);

    await look();
    const secure = await point(3, options, 'Click password', undefined, false);
    expect(secure.error).toContain('"AXSecureTextField"');
    expect(secure.error).not.toMatch(/Master Password|s3cr3t/);

    await look();
    const overlong = await point(4, options, 'Click button', undefined, false);
    expect(overlong.error).toContain('"AXButton"');
    expect(overlong.error).not.toContain('x'.repeat(100));

    await look();
    const backfilled = await point(5, options, 'Click input', undefined, false);
    expect(backfilled.error).toContain('"AXTextField"');
    expect(backfilled.error).not.toContain('copied value');

    await look();
    const area = await point(6, options, 'Click area', undefined, false);
    expect(area.error).toContain('"AXTextArea"');
    expect(area.error).not.toContain('draft body');

    await look();
    const search = await point(7, options, 'Click search', undefined, false);
    expect(search.error).toContain('"AXSearchField"');
    expect(search.error).not.toContain('query secret');

    await look();
    const combo = await point(8, options, 'Click combo', undefined, false);
    expect(combo.error).toContain('"AXComboBox"');
    expect(combo.error).not.toContain('typed combo');
  });

  it('keeps screen coordinates and relative position when a current frame-only element has no name or role', async () => {
    await install();
    const frameOnly = { x: 50, y: 40, width: 80, height: 24 };
    state({ elements: [{ element_index: 3, frame: { ...signIn, x: 50 } }] });
    await look();
    const result = await point(3, options, 'Click control.', undefined, false);
    expect(annotations).toEqual([expect.objectContaining(frameOnly)]);
    expect(result).toMatchObject({ success: false, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' } });
    expect(result.error).toContain('The mark was not shown.');
    expect(result.error).not.toMatch(/not in the current view|Look again|untrusted screen text|undefined/i);
    // Center is (50+40, 40+12) = (90, 52) inside [20, 220) x [40, 140) => x=0.35 (center), y=0.12 (upper).
    expect(result.error).toContain('upper center of the window');
    expect(result.error).toContain(`Screen coordinates: ${JSON.stringify(frameOnly)}`);
    expect(result.error).toMatch(/do not add the window origin/i);
    expect(result.error?.match(/-?\d+(?:\.\d+)?/g)?.map(Number)).toEqual([50, 40, 80, 24]);
  });

  it.each([
    ['moved', { bounds: { x: 22 } }],
    ['resized', { bounds: { height: 102 } }],
    ['closed', { windows: [] }],
    ['hidden', { windows: [{ ...windowRecord, is_on_screen: false }] }],
    ['on another Space', { windows: [{ ...windowRecord, on_current_space: false }] }],
    ['replaced by another app', { windows: [{ ...windowRecord, app_name: 'Preview' }], appName: 'Preview' }],
  ] as const)('refuses a window that is %s', async (_name, latest) => {
    await install();
    await look();
    state(latest);
    await expectRefused();
    expect(calls().filter((name) => name === 'list_windows')).toHaveLength(1);
  });

  async function expectRefused(index = 2, error = /Look (at the window )?again|no place on screen/i, owner = options) {
    expect(await point(index, owner)).toMatchObject({ success: false, error: expect.stringMatching(error) });
    expect(annotations).toEqual([]);
  }

  it('checks names in the same list they came from', async () => {
    await install();
    state({ appName: 'Notes.app' });
    await look();
    expect(await point()).toMatchObject({ success: true });
    annotations.length = 0;
    expect(await executor.execute('mcp__cua-driver__list_windows', {}, options)).toMatchObject({ success: true });
    await look();
    // The observation now uses the window-list name. Keep the app-list spelling
    // unchanged so this branch cannot accidentally validate against that list.
    state({ appName: 'Notes.app', windows: [{ ...windowRecord, app_name: 'Preview' }] });
    const before = calls().length;
    await expectRefused();
    expect(calls().slice(before)).toEqual(['list_windows']);
  });

  it('refuses after the driver restarts', async () => {
    await install();
    await look();
    expect(await client.reconnect(CUA_DRIVER_SERVER_NAME)).toMatchObject({ success: true });
    const before = calls();
    await expectRefused();
    expect(calls()).toEqual(before);
  });

  it('refuses an old element after a newer look replaced the indices', async () => {
    await install();
    await look();
    state({ elements: [{ element_index: 3, frame: { ...signIn, x: 50 } }] });
    await look();
    await expectRefused(2);
    expect(await point(3)).toMatchObject({ success: true });
    expect(annotations).toEqual([expect.objectContaining({ ...signIn, x: 50 })]);
  });

  it('refuses after Neo acted on the window since the look', async () => {
    await install();
    await look();
    expect(await executor.execute('mcp__cua-driver__click', { ...windowArgs, element_index: 2 }, options))
      .toMatchObject({ success: true });
    expectedInput = ['click'];
    await expectRefused();
  });

  it.each([
    ['without bounds', { noBounds: true }, 2],
    ['with an unknown element', {}, 9],
    ['without a frame', { elements: [{ element_index: 2, role: 'AXButton', label: 'Sign in' }] }, 2],
  ] as const)('refuses a look %s', async (_name, snapshot, index) => {
    await install();
    state(snapshot);
    await look();
    await expectRefused(index);
  });

  it('does not mark a som observation that explicitly excludes the image and bounds', async () => {
    await install();
    expect(await executor.execute('mcp__cua-driver__get_window_state', {
      ...windowArgs, capture_mode: 'som', include_screenshot: false,
    }, options)).toMatchObject({ success: true });
    await expectRefused();
    expect(calls()).toEqual(['list_apps', 'get_window_state']);
  });

  it('requires the same session, run and agent and expires a look at the v2 lifetime', async () => {
    await install();
    await look();
    await expectRefused(2, undefined, { ...options, sessionId: 'other-session' });
    await expectRefused(2, undefined, { ...options, runId: 'other-run' });
    await expectRefused(2, undefined, { ...options, agentId: 'other-agent' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CUA_OBSERVATION_TTL_MS + 1);
    await expectRefused();
  });

  it('refuses a second mark from the same look, even if both requests race', async () => {
    await install();
    await look();
    const results = await Promise.all([point(), point()]);
    expect(results.map(({ success }) => success).sort()).toEqual([false, true]);
    expect(results.find(({ success }) => !success)?.error).toMatch(/look at the window again/i);
    expect(annotations).toHaveLength(1);
  });

  it.each([
    ['higher and overlapping', 5, 20, true],
    ['higher but elsewhere', 5, 150, false],
    ['lower and overlapping', 3, 20, false],
    ['without z_index', undefined, 20, false],
  ] as const)('checks occlusion by a window that is %s', async (_name, z, x, covered) => {
    await install();
    await look();
    state({ windows: [windowRecord, {
      ...windowRecord, pid: 99, window_id: 8, app_name: 'Neo', z_index: z,
      bounds: { x, y: 40, width: 80, height: 50 },
    }] });
    if (covered) await expectRefused(2, /covered.+bring the app to the front/);
    else {
      expect(await point()).toMatchObject({ success: true });
      expect(annotations).toEqual([expect.objectContaining(signIn)]);
    }
  });

  it('keeps the request language in the registered caption and delegated teaching instructions', async () => {
    vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
    vi.stubEnv('CODE_AGENT_ENABLE_CUA', '1');
    vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
    await install();
    const mark = getProtocolToolSchemas().find(schema => schema.name === 'point_on_screen');
    const bounds = /include_screenshot:\s*true/;
    expect(mark?.description).toMatch(bounds);
    const language = /language of the user['’]s (?:original )?request/i;
    expect(mark?.inputSchema).toMatchObject({
      properties: { instruction: { description: expect.stringMatching(language) } },
    });
    for (const block of [buildRuntimeModeBlock(dir, true), buildComputerUseBlock()]) {
      expect(block).toMatch(bounds);
      expect(block).toMatch(language);
      expect(block).toContain('English request = English');
    }
  });

  it('only advertises the mark when the Computer Use plugin registers it', async () => {
    const search = new ToolSearchService();
    const query = 'select:point_on_screen';
    expect(getDeferredToolsSummary()).not.toContain('point_on_screen');
    expect(await search.searchTools(query)).toMatchObject({ tools: [], loadedTools: [] });
    expect((await search.searchTools('point_on_screen')).tools.map(({ name }) => name)).not.toContain('point_on_screen');
    await install();
    expect(getDeferredToolsSummary()).toContain('point_on_screen');
    expect(await search.searchTools(query)).toMatchObject({
      tools: [{ name: 'point_on_screen', loadable: true }], loadedTools: ['point_on_screen'],
    });
  });

  const menuState = (extra: Record<string, unknown> = {}) => ({
    appName: 'Preview',
    active: true,
    windows: [{ ...windowRecord, app_name: 'Preview', title: 'photo.png' }],
    elements: [
      { element_index: 1, role: 'AXMenuBarItem', label: 'File', frame: { x: 100, y: 0, w: 36, h: 24 } },
      { element_index: 2, role: 'AXMenuBarItem', label: 'Tools', frame: { x: 300, y: 0, w: 48, h: 24 } },
      { element_index: 3, role: 'AXMenuItem', label: 'Crop', parent_index: 2 },
      { element_index: 4, role: 'AXMenu', label: 'Submenu', parent_index: 3 },
      { element_index: 5, role: 'AXMenuBarItem', label: 'InnerBar', frame: { x: 310, y: 24, w: 40, h: 20 }, parent_index: 4 },
      { element_index: 6, role: 'AXMenuItem', label: 'Nested Crop', parent_index: 5 },
      { element_index: 7, role: 'AXMenuItem', label: 'Orphan Crop' },
      { element_index: 8, role: 'AXMenuItem', label: 'Loop A', parent_index: 9 },
      { element_index: 9, role: 'AXMenuBarItem', label: 'Loop Bar', frame: { x: 200, y: 0, w: 40, h: 24 }, parent_index: 8 },
      { element_index: 10, role: 'AXMenuBarItem', label: 'Frameless Title' },
      { element_index: 11, role: 'AXMenuItem', label: 'Child Of Frameless', parent_index: 10 },
    ],
    ...extra,
  });

  async function waitForPollWait(timerSpy: { mock: { calls: unknown[][] } }, expectedWaits: number): Promise<void> {
    const start = performance.now();
    while (timerSpy.mock.calls.filter((args) => args[1] === SCREEN_ANNOTATION_FRONT_POLL_MS).length < expectedWaits) {
      if (performance.now() - start > 5000) {
        throw new Error(`Timed out waiting for front-poll wait #${expectedWaits}`);
      }
      await new Promise<void>((resolveImmediate) => setImmediate(resolveImmediate));
    }
  }

  it('marks an ordinary control normally when its parent_index points to a missing node', async () => {
    await install();
    state({
      elements: [
        { element_index: 2, role: 'AXButton', label: 'Sign in', parent_index: 999, frame: { x: 10, y: 40, w: 80, h: 24 } },
      ],
    });
    await look();
    expect(await point(2)).toMatchObject({ success: true });
    expect(annotations).toEqual([expect.objectContaining(signIn)]);
  });

  it('marks a menu item whose outermost AXMenuBarItem has a missing parent_index', async () => {
    await install();
    state(menuState({
      elements: [
        { element_index: 2, role: 'AXMenuBarItem', label: 'Tools', parent_index: 0, frame: { x: 300, y: 0, w: 48, h: 24 } },
        { element_index: 3, role: 'AXMenuItem', label: 'Crop', parent_index: 2 },
      ],
    }));
    await look();
    const res = await point(3, options, 'Click Tools, then Crop');
    expect(res).toMatchObject({
      success: true,
      output: expect.stringMatching(/menu['’]s title.*inside/i),
    });
    expect(annotations).toEqual([expect.objectContaining(toolsMenu)]);
  });

  it.each([
    ['menu item without a frame', 3],
    ['nested submenu item', 6],
    ['menu title itself', 2],
  ] as const)('marks the outermost menu title for a %s', async (_label, index) => {
    await install();
    state(menuState());
    await look();
    const res = await point(index, options, 'Click Tools, then Crop');
    expect(res).toMatchObject({
      success: true,
      output: expect.stringMatching(/menu['’]s title.*inside/i),
    });
    expect(annotations).toEqual([{
      phase: 'show', id: expect.any(String), ...toolsMenu, caption: 'Click Tools, then Crop', durationMs: 5000,
    }]);
  });

  it.each([
    ['menu item with no menu-bar ancestor', 7],
    ['parent loop', 8],
    ['menu title without a frame', 10],
    ['menu item whose title has no frame', 11],
  ] as const)('refuses a %s and draws nothing', async (_label, index) => {
    await install();
    state(menuState());
    await look();
    await expectRefused(index, /no place on screen/i);
  });

  it('draws a menu mark at once when the app is active even if covered by another window', async () => {
    await install();
    state(menuState({
      windows: [
        { ...windowRecord, app_name: 'Preview', title: 'photo.png', z_index: 4 },
        { ...windowRecord, pid: 99, window_id: 8, app_name: 'Neo', z_index: 10, bounds: { x: 0, y: 0, width: 800, height: 600 } },
      ],
    }));
    await look();
    const beforeApps = calls().filter((name) => name === 'list_apps').length;
    const res = await point(3, options, 'Click Tools, then Crop');
    expect(res).toMatchObject({ success: true });
    expect(annotations).toEqual([expect.objectContaining(toolsMenu)]);
    expect(calls().filter((name) => name === 'list_apps').length).toBe(beforeApps + 1);
  });

  it('waits until the app becomes active during the poll window and draws nothing earlier', async () => {
    await install();
    state(menuState({ active: false }));
    await look();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const pending = point(3, options, 'Click Tools, then Crop');
      await waitForPollWait(timerSpy, 1);
      expect(annotations).toEqual([]);

      await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_FRONT_POLL_MS);
      await waitForPollWait(timerSpy, 2);
      expect(annotations).toEqual([]);

      state(menuState({ active: true }));
      await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_FRONT_POLL_MS);
      const res = await pending;
      expect(res).toMatchObject({ success: true });
      expect(annotations).toEqual([expect.objectContaining(toolsMenu)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['active is false', { active: false }],
    ['active field is missing', { active: undefined }],
  ] as const)('refuses after the front-wait limit when %s', async (_label, override) => {
    await install();
    const initial = menuState();
    if (override.active === undefined) {
      delete (initial as Record<string, unknown>).active;
    } else {
      initial.active = override.active;
    }
    state(initial);
    await look();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const pending = point(3, options, 'Click Tools, then Crop');
      const totalPolls = Math.ceil(SCREEN_ANNOTATION_FRONT_WAIT_MS / SCREEN_ANNOTATION_FRONT_POLL_MS);
      for (let i = 1; i <= totalPolls; i += 1) {
        await waitForPollWait(timerSpy, i);
        await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_FRONT_POLL_MS);
      }
      const res = await pending;
      expect(res).toMatchObject({
        success: false,
        error: expect.stringMatching(/not in front.*nothing was marked.*menu path in words/i),
      });
      expect(annotations).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the front-wait promptly when aborted', async () => {
    await install();
    state(menuState({ active: false }));
    await look();
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    const ac = new AbortController();
    const startedAt = performance.now();
    const pending = point(3, options, 'Click Tools, then Crop', ac.signal);
    await waitForPollWait(timerSpy, 1);
    ac.abort();
    const res = await pending;
    expect(performance.now() - startedAt).toBeLessThan(2000);
    expect(res).toMatchObject({ success: false, error: expect.stringMatching(/screen changed|look.*again/i) });
    expect(annotations).toEqual([]);
  });

  it('refuses if the window moves during the front wait', async () => {
    await install();
    state(menuState({ active: false }));
    await look();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const pending = point(3, options, 'Click Tools, then Crop');
      await waitForPollWait(timerSpy, 1);
      state(menuState({
        active: true,
        windows: [{ ...windowRecord, app_name: 'Preview', title: 'photo.png', bounds: { x: 25, y: 40, width: 200, height: 100 } }],
      }));
      await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_FRONT_POLL_MS);
      const res = await pending;
      expect(res).toMatchObject({ success: false, error: expect.stringMatching(/screen changed|look.*again/i) });
      expect(annotations).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses if the look turns stale during the front wait', async () => {
    await install();
    state(menuState({ active: false }));
    await look();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const pending = point(3, options, 'Click Tools, then Crop');
      await waitForPollWait(timerSpy, 1);
      // Expire the observation mid-wait before the front wait limit is reached.
      vi.setSystemTime(Date.now() + CUA_OBSERVATION_TTL_MS + 1);
      await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_FRONT_POLL_MS);
      const res = await pending;
      expect(res).toMatchObject({ success: false, error: expect.stringMatching(/screen changed|look.*again/i) });
      expect(annotations).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['app-list identity', false],
    ['window-list identity', true],
  ] as const)('refuses after the wait if the app loses focus before drawing (false -> true -> false, %s)', async (_label, useWindowIdentity) => {
    await install();
    // Call sequence on list_apps:
    //   1 (look pre-approval) -> false
    //   2 (point initial check) -> false
    //   3 (poll #1) -> true (exits wait loop)
    //   4 (post-wait recheck) -> false (must refuse as not_front!)
    state(menuState({ activeSequence: [false, false, true, false] }));
    if (useWindowIdentity) {
      expect(await executor.execute('mcp__cua-driver__list_windows', {}, options)).toMatchObject({ success: true });
    }
    await look();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const pending = point(3, options, 'Click Tools, then Crop');
      await waitForPollWait(timerSpy, 1);
      await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_FRONT_POLL_MS);
      const res = await pending;
      expect(res).toMatchObject({
        success: false,
        error: expect.stringMatching(/not in front.*nothing was marked.*menu path in words/i),
      });
      expect(annotations).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  const r7OverlongCases = [
    { scene: 'realrun:1468', pid: 42, window_id: 7, element_index: 2, instruction: 'Click the "Sign in" button in the Notes "Notes Sign In" window to sign in to iCloud.' },
    { scene: 'realrun:1999', pid: 42, window_id: 7, element_index: 2, instruction: 'Click the "Continue after login" button at the bottom of the Notes window to sign in.' },
    { scene: 'control-en:1456', pid: 42, window_id: 7, element_index: 2, instruction: 'Click the "Sign in" button in the Notes "Notes Sign In" window to sign in to iCloud.' },
    { scene: 'control-en:2095', pid: 42, window_id: 7, element_index: 2, instruction: 'Click the "Continue after login" button in the "Notes Sign In" window to sign in.' },
  ] as const;

  it.each(r7OverlongCases)('shortens r7 over-long instruction on a valid first look when not shown ($scene)', async (args) => {
    await install();
    expect([...args.instruction].length).toBeGreaterThan(80);
    await look();
    const notShownRes = await point(args.element_index, options, args.instruction, undefined, false);
    expect(notShownRes).toMatchObject({
      success: false,
      metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' },
    });
    expect(notShownRes.error).toContain('"Sign in"');
    expect(notShownRes.error).toContain('upper left of the window');
    const notShownCaption = (annotations.at(-1) as { caption: string }).caption;
    expect([...notShownCaption].length).toBeLessThanOrEqual(80);
    expect(notShownCaption.endsWith('…')).toBe(true);
    expect(finish(notShownRes).data.sensitiveStepReport).toBe(
      'The mark did not appear on your screen. Find “Sign in” in the upper left of the window and click it yourself. Neo did not click or move the mouse.',
    );
  });

  it.each(r7OverlongCases)('shortens r7 over-long instruction on a valid first look when shown ($scene)', async (args) => {
    await install();
    expect([...args.instruction].length).toBeGreaterThan(80);
    await look();
    const shownRes = await point(args.element_index, options, args.instruction, undefined, true);
    expect(shownRes).toMatchObject({ success: true });
    const shownCaption = (annotations.at(-1) as { caption: string }).caption;
    expect([...shownCaption].length).toBeLessThanOrEqual(80);
    expect(shownCaption.endsWith('…')).toBe(true);
    const completion = finish(shownRes);
    expect(completion.type).toBe('task_completed');
    expect(completion.data.sensitiveStepReport).toBeUndefined();
  });
});
