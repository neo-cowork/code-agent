import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { endCuaTakeover, finishCuaTakeoverCall, noteCuaTakeoverCall } from '../../../src/host/mcp/cuaTakeoverWindow';
import { createHealthRouter } from '../../../src/web/routes/health';

let server: http.Server | undefined;
const run = { sessionId: 'talk', runId: 'run-1' };

afterEach(async () => {
  endCuaTakeover(run);
  await new Promise((resolve) => { server?.close(resolve); });
});

it('tells a page that missed signals which conversations operate the desktop right now', async () => {
  const app = express();
  app.use('/api', createHealthRouter({
    handlers: new Map(),
    getBuildInfo: () => null,
    getPersistenceHealth: () => ({ status: 'available', mode: 'database', durable: true, message: 'ok', checkedAt: 1 }),
    getDurableRunReady: () => true,
  }));
  server = await new Promise<http.Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const { port } = server.address() as AddressInfo;
  const open = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/agent/list-cua-takeovers`);
    return (await response.json() as { windows: Array<Record<string, unknown>> }).windows;
  };
  expect(await open()).toEqual([]);

  noteCuaTakeoverCall({
    toolCallId: 'call-1', toolName: 'drag', args: { pid: 42 }, lockScope: 'talk', owner: { ...run, emit: vi.fn() },
  });
  expect(await open()).toEqual([expect.objectContaining({ ownerSessionId: 'talk', pointerHeld: true })]);
  finishCuaTakeoverCall('call-1');
  expect(await open()).toEqual([expect.objectContaining({ ownerSessionId: 'talk', pointerHeld: false })]);

  endCuaTakeover(run);
  expect(await open()).toEqual([]);
});
