// @vitest-environment node
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { expect, it } from 'vitest';
import { authMiddleware, SERVER_AUTH_TOKEN } from '../../src/web/middleware/auth';
import { createQuitGuardRouter } from '../../src/web/routes/quitGuard';

const run = (...args: string[]) => promisify(execFile)(process.execPath,
  ['scripts/acceptance/windows-realrun/resident-preflight.mjs', ...args]);

it.each(['shell', 'standalone'])('authenticates the current staged %s root before fallback', async launch => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'Neo 中文 '));
  const data = path.join(stage, 'isolated');
  fs.mkdirSync(data);
  const app = express();
  let attempts = 0;
  app.use('/api', (_req, _res, next) => { attempts++; next(); }, authMiddleware,
    createQuitGuardRouter({ getSnapshot: async () => ({ activeRuns: 2, armedSchedules: 0 }) }));
  const server = app.listen(0, '127.0.0.1');
  const write = (root: string, value: string) => fs.writeFileSync(path.join(root, '.dev-token'), value);
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('missing listener');
    const snapshot = (root: string) => run('snapshot', root, data, String(addr.port));
    const layout = () => run('layout', stage, launch).then(r => r.stdout.trim());
    await expect(layout()).rejects.toThrow();
    for (const root of [stage, path.join(stage, '_up_')]) {
      fs.mkdirSync(path.join(root, 'dist/web'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist/web/webServer.cjs'), '');
      if (launch === 'standalone') {
        if (root !== stage) expect(await layout()).toBe('flat');
        fs.mkdirSync(path.join(root, 'dist/bundled-node'));
        fs.writeFileSync(path.join(root, 'dist/bundled-node/node.exe'), '');
      }
      expect(await layout()).toBe(root === stage ? 'flat' : 'nested');
      write(root, SERVER_AUTH_TOKEN);
      write(data, randomUUID());
      attempts = 0;
      expect(JSON.parse((await snapshot(root)).stdout).activeRuns).toBe(2);
      expect(attempts).toBe(1);
      write(root, randomUUID());
      write(data, SERVER_AUTH_TOKEN);
      await snapshot(root);
      expect(attempts).toBe(3);
      write(root, 'invalid');
      await snapshot(root);
      expect(attempts).toBe(4);
      fs.unlinkSync(path.join(data, '.dev-token'));
      await expect(snapshot(root)).rejects.toThrow('HOST_QUIT_GUARD_UNAVAILABLE');
      fs.unlinkSync(path.join(root, '.dev-token'));
      await expect(snapshot(root)).rejects.toThrow('HOST_QUIT_GUARD_UNAVAILABLE');
      expect(attempts).toBe(4);
      write(data, randomUUID());
      await expect(snapshot(root)).rejects.toMatchObject({ stdout: '', stderr: 'HOST_QUIT_GUARD_UNAVAILABLE\n' });
      expect(attempts).toBe(5);
    }
  } finally {
    server.close();
    fs.rmSync(stage, { recursive: true, force: true });
  }
}, 15000);
