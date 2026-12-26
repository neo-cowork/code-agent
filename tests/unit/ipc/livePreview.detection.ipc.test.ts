import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerLivePreviewHandlers } from '../../../src/host/ipc/livePreview.ipc';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

type Handler = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;
let root: string;
let detect: (projectPath: string) => Promise<IPCResponse>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'live-preview-detection-'));
  const handlers = new Map<string, Handler>();
  registerLivePreviewHandlers({ handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } as never);
  const handle = handlers.get(IPC_DOMAINS.LIVE_PREVIEW)!;
  detect = (projectPath) => handle(null, { action: 'detectFramework', payload: { path: projectPath } });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('registered Live Preview detection handler', () => {
  it('reports a nonexistent directory without serializing its path', async () => {
    expect(await detect(path.join(root, 'missing'))).toEqual({
      success: true,
      data: { supported: false, reasonCode: 'directory-not-found', framework: 'unknown', packageManager: 'npm', devScript: null },
    });
  });

  it.each([
    ['package-json-unavailable', undefined, 'unknown', null],
    ['package-json-unavailable', '{invalid', 'unknown', null],
    ['next-not-supported', '{"dependencies":{"next":"*"},"scripts":{"dev":"next dev"}}', 'next', 'next dev'],
    ['unknown-framework', '{}', 'unknown', null],
    ['missing-start-script', '{"devDependencies":{"vite":"*"}}', 'vite', null],
  ] as const)('returns %s via the registered route (package.json: %s)', async (reasonCode, manifest, framework, devScript) => {
    if (manifest) writeFileSync(path.join(root, 'package.json'), manifest);
    expect(await detect(root)).toEqual({
      success: true,
      data: { supported: false, reasonCode, framework, devScript, packageManager: 'npm' },
    });
  });

  it('returns a supported project with its actual startup script', async () => {
    const devScript = 'vite --mode weekly-report';
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      devDependencies: { vite: '*' },
      scripts: { dev: devScript },
    }));
    expect(await detect(root)).toEqual({
      success: true,
      data: { supported: true, framework: 'vite', devScript, packageManager: 'npm' },
    });
  });
});
