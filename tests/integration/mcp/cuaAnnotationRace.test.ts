import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { resetCuaBudget } from '../../../src/host/mcp/cuaTrajectoryBudget';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';
import { activate } from '../../../src/host/plugins/builtin/computerUse';
import { settleScreenAnnotation } from '../../../src/host/plugins/builtin/computerUse/screenAnnotationBridge';
import type { AgentEvent } from '../../../src/shared/contract';
import type { ToolModule } from '../../../src/host/protocol/tools';
import { registerProtocolTool, unregisterProtocolTool } from '../../../src/host/tools/protocolToolRegistration';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const windowArgs = { pid: 42, window_id: 7 };

function replyPair() {
  const waiting: Array<() => void> = [];
  return () => new Promise<void>((resolveReply) => {
    waiting.push(resolveReply);
    if (waiting.length === 2) waiting.splice(0).forEach((release) => release());
  });
}

describe('native point_on_screen race through ToolExecutor and stdio', () => {
  const client = getMCPClient();
  const sessionId = 'annotation-race';
  const options = { sessionId, runId: 'annotation-run', agentId: 'desktop-agent' };
  const registered: string[] = [];
  let dir: string;
  let executor: ToolExecutor;
  let annotations: unknown[];

  beforeEach(async () => {
    dir = mkdtempSync(resolve(tmpdir(), 'neo-cua-annotation-'));
    const log = resolve(dir, 'driver.jsonl');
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
  });

  afterEach(async () => {
    for (const tool of registered.splice(0)) unregisterProtocolTool(tool);
    await client.removeServer(CUA_DRIVER_SERVER_NAME);
    resetCuaBudget(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { force: true, recursive: true });
  });

  async function install() {
    const registerToolModule = (module: ToolModule) => {
      registerProtocolTool(module.schema, async () => module);
      registered.push(module.schema.name);
    };
    await activate({ registerToolModule, log: vi.fn() } as unknown as Parameters<typeof activate>[0]);
  }

  async function look() {
    expect(await executor.execute('mcp__cua-driver__get_window_state', { ...windowArgs, capture_mode: 'som' }, options))
      .toMatchObject({ success: true });
  }

  function point() {
    return executor.execute('point_on_screen', { ...windowArgs, element_index: 2, instruction: 'Click Sign in.' }, {
      ...options,
      emitEvent(type, data) {
        if (type !== 'screen_annotation') return;
        annotations.push(data);
        settleScreenAnnotation((data as Extract<AgentEvent, { type: 'screen_annotation' }>['data']).id, true);
      },
    });
  }

  it('consumes one look only once when both window and app replies arrive together', async () => {
    await install();
    await look();

    const windows = replyPair();
    const apps = replyPair();
    const callTool = client.callTool.bind(client);
    let windowReplies = 0;
    vi.spyOn(client, 'callTool').mockImplementation(async (...args) => {
      const reply = await callTool(...args);
      if (args[0].includes(':annotation:list_windows')) {
        windowReplies++;
        await windows();
      } else if (args[0].includes(':annotation:list_apps')) {
        await apps();
      }
      return reply;
    });

    const results = await Promise.all([point(), point()]);
    expect(windowReplies).toBe(2);
    expect(results.map(({ success }) => success).sort()).toEqual([false, true]);
    expect(results.find(({ success }) => !success)?.error).toMatch(/look at the window again/i);
    expect(annotations).toHaveLength(1);
  });
});
