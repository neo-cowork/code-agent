import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import {
  createDevRouter,
  devExecToolRequiresAllowWrite,
  isDevApiEnabled,
  isDevExecToolAllowed,
  normalizeDevCompactStateSeed,
  normalizeDevTodoItems,
} from '../../../src/web/routes/dev';

describe('dev route guard', () => {
  it('requires an explicit dev API or E2E flag', () => {
    expect(isDevApiEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(isDevApiEnabled({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isDevApiEnabled({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isDevApiEnabled({ CODE_AGENT_E2E: '1' } as NodeJS.ProcessEnv)).toBe(true);
    expect(isDevApiEnabled({ CODE_AGENT_ENABLE_DEV_API: 'true' } as NodeJS.ProcessEnv)).toBe(true);
    expect(isDevApiEnabled({
      CODE_AGENT_ENABLE_DEV_API: 'true',
      CODE_AGENT_TAURI_BOOT_TOKEN: 'boot-token',
    } as NodeJS.ProcessEnv)).toBe(false);
  });

  it('allows only bounded planning tools for app-host recovery smoke', () => {
    expect(isDevExecToolAllowed('task_create')).toBe(true);
    expect(isDevExecToolAllowed('task_list')).toBe(true);
    expect(isDevExecToolAllowed('task_update')).toBe(true);
    expect(isDevExecToolAllowed('Bash')).toBe(false);
    // delegate_task 只在 e2e 模式下可达：它能用任意 prompt 起带 shell/文件工具的后台 agent，
    // 不能随 CODE_AGENT_ENABLE_DEV_API 常驻（PR#1601 ai-review）
    expect(isDevExecToolAllowed('delegate_task', { CODE_AGENT_ENABLE_DEV_API: 'true' })).toBe(false);
    expect(isDevExecToolAllowed('delegate_task', { CODE_AGENT_E2E: '1' })).toBe(true);
    expect(devExecToolRequiresAllowWrite('delegate_task')).toBe(true);
    expect(isDevExecToolAllowed('bash')).toBe(false);

    expect(devExecToolRequiresAllowWrite('task_create')).toBe(true);
    expect(devExecToolRequiresAllowWrite('task_update')).toBe(true);
    expect(devExecToolRequiresAllowWrite('task_list')).toBe(false);
  });

  it('normalizes bounded dev todo seed payloads', () => {
    expect(normalizeDevTodoItems([
      {
        content: 'Persist todo',
        status: 'in_progress',
        activeForm: 'Persisting todo',
      },
    ])).toEqual([
      {
        content: 'Persist todo',
        status: 'in_progress',
        activeForm: 'Persisting todo',
      },
    ]);

    expect(() => normalizeDevTodoItems([
      {
        content: 'Bad todo',
        status: 'cancelled',
        activeForm: 'Bad todo',
      },
    ])).toThrow(/status must be/);
  });

  it('normalizes bounded dev compact state seed payloads', () => {
    expect(normalizeDevCompactStateSeed({
      sessionId: 'session-1',
      summaryMessageId: 'compact-1',
      summary: 'Compacted history',
      compactedMessageIds: ['u1', 'a1'],
      preservedMessageIds: ['a2'],
      anchorMessageId: 'a1',
    })).toEqual({
      sessionId: 'session-1',
      summaryMessageId: 'compact-1',
      summary: 'Compacted history',
      compactedMessageIds: ['u1', 'a1'],
      preservedMessageIds: ['a2'],
      anchorMessageId: 'a1',
    });

    expect(normalizeDevCompactStateSeed({
      sessionId: 'session-2',
    })).toMatchObject({
      sessionId: 'session-2',
      summaryMessageId: 'session-2-compact-summary',
      compactedMessageIds: ['session-2-compact-source-user', 'session-2-compact-source-assistant'],
      preservedMessageIds: [],
      anchorMessageId: 'session-2-compact-source-assistant',
    });

    expect(() => normalizeDevCompactStateSeed({
      sessionId: 'session-3',
      compactedMessageIds: 'bad',
    })).toThrow(/compactedMessageIds must be an array/);
  });
});

describe('workspace file previews', () => {
  it('applies screenshot restrictions only under the configured managed root', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-preview-'));
    const dataDir = path.join(home, 'custom-data');
    const screenshotDir = path.join(dataDir, 'tool-screenshots', 'session');
    const upload = path.join(dataDir, 'uploads', 'upload-id', 'tool-screenshots', 'clip.mp4');
    const diagram = path.join(home, 'project', 'tool-screenshots', 'diagram.png');
    const capture = path.join(screenshotDir, 'screenshot_123.png');
    const note = path.join(screenshotDir, 'notes.txt');
    const escape = path.join(screenshotDir, 'escape.png');
    const appPaths = await import('../../../src/host/platform/appPaths');
    const dataPath = vi.spyOn(appPaths, 'getUserDataPath').mockReturnValue(dataDir);
    vi.stubEnv('CODE_AGENT_HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    const app = express().use('/api', createDevRouter({
      pendingDevPermissions: new Map(),
      runRegistry: new RunRegistry(),
      logger: { info() {}, warn() {}, error() {} },
    }));
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });
      for (const file of [upload, diagram, capture, note]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, path.basename(file));
      }
      fs.symlinkSync(diagram, escape);
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspace/file`;
      const read = (file: string) => fetch(`${base}?${new URLSearchParams({ path: file })}`);

      for (const file of [upload, diagram]) {
        const response = await read(file);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe(path.basename(file));
      }
      const response = await read(`~/${path.relative(home, capture)}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(await response.text()).toBe(path.basename(capture));

      for (const file of [note, escape]) {
        const denied = await read(file);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({ error: 'Access denied: not a screenshot path' });
      }

      // 带文件名的别名只给浏览器显示，读哪个文件、能不能读都和原地址一样。
      const named = (file: string, shown: string) => fetch(`${base}/${encodeURIComponent(shown)}?${new URLSearchParams({ path: file })}`);
      const alias = await named(diagram, 'shown name.pdf');
      expect(alias.status).toBe(200);
      expect(await alias.text()).toBe(path.basename(diagram));
      const aliasDenied = await named(note, 'diagram.png');
      expect(aliasDenied.status).toBe(403);
      const probe = await fetch(`${base}/x.pdf?${new URLSearchParams({ path: diagram })}`, { method: 'HEAD' });
      expect(probe.status).toBe(200);
      expect(probe.headers.get('content-length')).toBe(String(path.basename(diagram).length));
      expect((await fetch(`${base}/x/y?${new URLSearchParams({ path: diagram })}`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      dataPath.mockRestore();
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
