import { randomUUID } from 'node:crypto';
import { CuaStateAdapter, type CuaDriverPort } from '../../src/host/mcp/cuaStateAdapter';
import { CuaStatefulComputerUseHandler } from '../../src/host/plugins/builtin/computerUse/cuaStatefulComputerUse';
import { RunRegistry } from '../../src/host/runtime/runRegistry';
import { SurfaceExecutionRuntime } from '../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import { getDefaultMCPServers } from '../../src/host/mcp/mcpDefaultServers';
import { getMCPClient } from '../../src/host/mcp/mcpClient';
import { CUA_DRIVER_SERVER_NAME as driver } from '../../src/host/mcp/types';
import type { ComputerUseRootRefV1, ComputerUseStateViewV1, ComputerUseMutationV1 } from '../../src/shared/contract/desktop';
import type { Context } from './execute';

export async function desktop(ctx: Context, port?: CuaDriverPort, now?: () => number) {
  const registry = new RunRegistry();
  const runtime = new SurfaceExecutionRuntime({ runRegistry: registry });
  const runId = randomUUID();
  const sessionId = randomUUID();
  const agentId = 'live-screen-spike';
  const identity = { runId, conversationId: sessionId, agentId, emitSurfaceEvent() {} };
  const workspace = process.cwd();
  const { targetApp, signal } = ctx;
  const handler = new CuaStatefulComputerUseHandler(port ? new CuaStateAdapter(port, now) : undefined, runtime);
  if (!port) {
    const server = getDefaultMCPServers().find(s => s.name === driver);
    if (!server?.enabled) throw Error('CUA unavailable');
    const client = getMCPClient();
    client.addServer(server);
    if (!await client.ensureConnected(driver)) {
      await client.removeServer(driver);
      throw Error('CUA disconnected');
    }
  }
  registry.start({ runId, sessionId, workspace });
  async function invoke(args: Record<string, unknown>) {
    signal.throwIfAborted();
    const result = await handler.execute({ ...args, targetApp }, {
      sessionId, agentId, runId, workspace, workingDir: workspace, currentToolCallId: randomUUID(),
      abortSignal: signal, emit() {}, logger: { debug() {}, info() {}, warn() {}, error() {} },
    }, async (tool, input) => ({
      allow: ctx.permit(tool, input.targetApp), reason: 'experiment approval policy',
    }));
    if (!result.ok) {
      if (result.error.includes('stale_state')) throw Error('stale_state');
      throw Error(result.code);
    }
    return { body: JSON.parse(result.output), image: result.meta?.imageBase64 };
  }
  let alternateWindow: number | undefined;
  return {
    async observe() {
      const { body } = await invoke({ operation: 'list_roots', onScreenOnly: true });
      const windows = (body.roots as ComputerUseRootRefV1[]).filter(r => r.appName === targetApp);
      // The switch task starts with two windows ordered front to back.
      // Keep the chosen ID when input changes the stacking order.
      if (ctx.switchWindow) alternateWindow ??= windows[1]?.windowId;
      const target = ctx.switchWindow ? windows.find(r => r.windowId === alternateWindow) : windows[0];
      if (!target) return;
      const result = await invoke({ operation: 'observe', target, includeScreenshot: true });
      return { state: result.body.state as ComputerUseStateViewV1, image: result.image, at: Date.now() };
    },
    async act(stateId: string, mutation: ComputerUseMutationV1) {
      await invoke({ operation: 'act', stateId, mutation });
    },
    async close() {
      try { await runtime.endRun(identity); }
      finally {
        if (!port) await getMCPClient().removeServer(driver);
      }
    },
  };
}
