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
import type { AgentEvent } from '../../../src/shared/contract';
import { CUA_OBSERVATION_TTL_MS } from '../../../src/shared/constants/cuaSensitiveStep';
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
const inputTools = /^(click|double_click|right_click|set_value|type_text|press_key|hotkey|scroll|drag)$/;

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

  function point(elementIndex = 2, owner = options, shown = true, beforeAck?: () => void) {
    return executor.execute('point_on_screen', { ...windowArgs, element_index: elementIndex, instruction: 'Click Sign in.' }, {
      ...owner,
      emitEvent(type, data) {
        if (type !== 'screen_annotation') return;
        annotations.push(data);
        if (process.env.CUA_ANNOTATION_TEST_TRACE === '1') console.info(JSON.stringify({ type, data }));
        beforeAck?.();
        settleScreenAnnotation((data as Extract<AgentEvent, { type: 'screen_annotation' }>['data']).id, shown);
      },
    });
  }

  function calls(): string[] {
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).toolName);
  }

  it('emits the native Sign in frame from the authorized look', async () => {
    await install();
    await look();
    expect(await point()).toMatchObject({ success: true });
    expect(annotations).toEqual([{
      phase: 'show', id: expect.any(String), ...signIn, caption: 'Click Sign in.', durationMs: 5000,
    }]);
    expect(calls()).toEqual(['list_apps', 'get_window_state', 'list_windows', 'list_apps']);
  });

  it('reports the observed Sign in button in screen coordinates when the mark is not shown', async () => {
    await install();
    await look();
    const result = await point(2, options, false);
    expect(annotations).toEqual([expect.objectContaining(signIn)]);
    expect(result).toMatchObject({ success: false, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' } });
    expect(result.error).toContain('The mark was not shown.');
    expect(result.error).toContain('"Sign in"');
    expect(result.error).toContain('upper left of the window');
    expect(result.error).toContain(`Screen coordinates: ${JSON.stringify(signIn)}`);
    // The window origin must not be added to the frame a second time.
    expect(result.error?.match(/-?\d+(?:\.\d+)?/g)?.map(Number)).toEqual([10, 40, 80, 24]);
    expect(calls()).toEqual(['list_apps', 'get_window_state', 'list_windows', 'list_apps']);
  });

  it('uses the current element role and location, never the caption or a field value', async () => {
    await install();
    state({ elements: [{ element_index: 2, role: 'AXTextField', value: 'private field',
      frame: { x: 170, y: 100, w: 30, h: 20 } }] });
    await look();
    const result = await point(2, options, false);
    expect(result.error).toContain('AXTextField');
    expect(result.error).toContain('lower right of the window');
    expect(result.error).not.toMatch(/Sign in|private field/);
  });

  it('requests another look without giving a position for an unresolvable target', async () => {
    await install();
    state({ elements: [{ element_index: 2, label: 'Sign in', role: 'AXButton' }] });
    await look();
    const result = await point(2, options, false);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/look again/i) });
    expect(result.error).not.toMatch(/\d|Sign in|left|right|coordinates/i);
    expect(annotations).toEqual([]);
  });

  it('withholds the position if the observation expires while waiting for the overlay', async () => {
    await install();
    await look();
    const result = await point(2, options, false, () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CUA_OBSERVATION_TTL_MS + 1);
    });
    expect(annotations).toEqual([expect.objectContaining(signIn)]);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/not shown.*look at the window again/i) });
    expect(result.error).not.toMatch(/\d|Sign in|left|right|coordinates/i);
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
      expect(block).toContain('control name and relative location');
      expect(block).toContain('never coordinates or offsets');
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
});
