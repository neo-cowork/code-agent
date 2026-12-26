import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Request, Response } from 'express';

const appPaths = vi.hoisted(() => ({ dataDir: '/fake/userdata' }));

vi.mock('../../../src/host/platform/appPaths', () => ({
  getUserDataPath: () => appPaths.dataDir,
}));

vi.mock('../../../src/host/services/infra/browser/managedBrowserHelpers', () => ({
  MANAGED_BROWSER_ARTIFACT_DIR: 'screenshots',
}));

vi.mock('../../../src/host/services/desktop/nativeDesktopService', () => ({
  resolveNativeDesktopCandidateRoots: () => ['/fake/userdata', '/fake/home/.code-agent'],
}));

import { handleScreenshot } from '../../../src/web/helpers/upload';

function mockReq(path: string): Request {
  return { query: { path } } as unknown as Request;
}

function mockRes() {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this; },
    json() { return this; },
    setHeader(key: string, value: string) { this.headers[key] = value; },
  };
  return res as unknown as Response & typeof res;
}

describe('handleScreenshot whitelist', () => {
  afterEach(() => {
    appPaths.dataDir = '/fake/userdata';
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('serves a physical task screenshot under a symlinked home', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-home-'));
    try {
      const home = path.join(base, 'alias');
      const target = path.join(base, 'real');
      const file = path.join(target, 'Neo', 'Task_1011_fetch', 'page.png');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'png');
      fs.symlinkSync(target, home, 'junction');
      vi.stubEnv('CODE_AGENT_HOME', home);
      vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(target, '.code-agent'));
      const pipe = vi.fn();
      vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);
      const res = mockRes();
      handleScreenshot(mockReq(fs.realpathSync(file)), res);
      expect(pipe).toHaveBeenCalledWith(res);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('serves browser screenshots from the runtime userData/screenshots dir', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/screenshots/screenshot_123.png'), res);

    expect(res.statusCode).toBe(0); // never set to 403/404
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves chat upload images from the runtime userData/uploads dir', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/uploads/11111111-1111-1111-1111-111111111111/pic.png'), res);

    expect(res.statusCode).toBe(0);
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves appshots from the runtime userData/appshots dir', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/appshots/a.png'), res);

    expect(res.statusCode).toBe(0);
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves native-desktop screenshots from a candidate root', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/home/.code-agent/native-desktop/screenshots/a.png'), res);

    expect(res.statusCode).toBe(0);
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves native-desktop screenshots using backslash separators (Windows-style subpath)', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/native-desktop\\screenshots\\a.png'), res);

    expect(res.statusCode).toBe(0);
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves pptx page previews from the runtime userData presentation cache dir', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/cache/presentation-page-previews/rev123/pages/deck-01.jpg'), res);

    expect(res.statusCode).toBe(0);
    expect(res.headers['Content-Type']).toBe('image/jpeg');
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves heic and legacy-office page images from the preview-formats cache', () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/cache/preview-formats/heic/abc.jpg'), res);

    expect(res.statusCode).toBe(0);
    expect(res.headers['Content-Type']).toBe('image/jpeg');
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('denies presentation cache lookalike dirs outside the runtime userData root', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/tmp/evil/cache/presentation-page-previews/rev123/pages/deck-01.jpg'), res);

    expect(res.statusCode).toBe(403);
  });

  it('serves agent work-dir images from the runtime userData/work dir（产物裂图 C.12）', () => {
    // ~/.code-agent(-dev)/work/ 下的真实图片此前被 403（不在白名单）→ 灰底问号裂图
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/work/session-1/pricing-chart.png'), res);

    expect(res.statusCode).toBe(0);
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(pipe).toHaveBeenCalledOnce();
  });

  it('serves agent images from the default work dir outside the data dir (~/Neo), legacy userData/work still served above', () => {
    const saved = { home: process.env.CODE_AGENT_HOME, data: process.env.CODE_AGENT_DATA_DIR };
    process.env.CODE_AGENT_HOME = '/fake/home';
    delete process.env.CODE_AGENT_DATA_DIR;
    try {
      vi.spyOn(fs, 'existsSync').mockReturnValue(true);
      const pipe = vi.fn();
      vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);
      const res = mockRes();
      handleScreenshot(mockReq('/fake/home/Neo/chart.png'), res);
      expect(res.statusCode).toBe(0);
      expect(pipe).toHaveBeenCalledOnce();
      const outside = mockRes();
      handleScreenshot(mockReq('/fake/home/Neo-other/chart.png'), outside);
      expect(outside.statusCode).toBe(403);
    } finally {
      if (saved.home === undefined) delete process.env.CODE_AGENT_HOME; else process.env.CODE_AGENT_HOME = saved.home;
      if (saved.data === undefined) delete process.env.CODE_AGENT_DATA_DIR; else process.env.CODE_AGENT_DATA_DIR = saved.data;
    }
  });

  it('denies traversal that escapes the work dir', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/work/../../etc/secret.png'), res);

    expect(res.statusCode).toBe(403);
  });

  it('serves images only from a persisted session working directory artifact subtree', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-session-artifact-'));
    const artifactDir = path.join(root, '.code-agent', 'artifacts', 'images');
    fs.mkdirSync(artifactDir, { recursive: true });
    const imagePath = path.join(artifactDir, 'generated.png');
    fs.writeFileSync(imagePath, 'png');
    const pipe = vi.fn();
    vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

    const res = mockRes();
    handleScreenshot(mockReq(imagePath), res, { sessionWorkingDirectories: [root] });

    expect(res.statusCode).toBe(0);
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(pipe).toHaveBeenCalledOnce();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('denies traversal and symlink escape from a bound session artifact subtree', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-session-artifact-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-session-outside-'));
    const artifactDir = path.join(root, '.code-agent', 'artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });
    const outsideImage = path.join(outside, 'secret.png');
    fs.writeFileSync(outsideImage, 'png');
    const symlinkPath = path.join(artifactDir, 'escaped.png');
    fs.symlinkSync(outsideImage, symlinkPath);

    const traversalRes = mockRes();
    handleScreenshot(
      mockReq(path.join(artifactDir, '..', '..', '..', path.basename(outside), 'secret.png')),
      traversalRes,
      { sessionWorkingDirectories: [root] },
    );
    expect(traversalRes.statusCode).toBe(403);

    const symlinkRes = mockRes();
    handleScreenshot(mockReq(symlinkPath), symlinkRes, { sessionWorkingDirectories: [root] });
    expect(symlinkRes.statusCode).toBe(403);

    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('denies non-image files inside the work dir', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/work/session-1/notes.md'), res);

    expect(res.statusCode).toBe(403);
  });

  it('denies paths outside any allowed screenshot dir', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/etc/passwd.png'), res);

    expect(res.statusCode).toBe(403);
  });

  it('denies native-desktop lookalike dirs outside candidate roots', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/tmp/x/native-desktop/screenshots/a.png'), res);

    expect(res.statusCode).toBe(403);
  });

  it('denies config-dir lookalike paths outside candidate roots', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/tmp/evil/.code-agent/native-desktop/screenshots/a.png'), res);

    expect(res.statusCode).toBe(403);
  });

  it.each(['.code-agent-dev2', 'custom-data'])('serves managed images and denies symlink escapes under %s', (dataName) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-managed-capture-'));
    try {
      const dataDir = path.join(home, dataName);
      vi.stubEnv('CODE_AGENT_HOME', home);
      vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
      appPaths.dataDir = dataDir;
      const dir = path.join(dataDir, 'tool-screenshots', 'session');
      fs.mkdirSync(dir, { recursive: true });
      const imagePath = path.join(dir, 'screenshot_123.png');
      const notePath = path.join(dir, 'notes.md');
      const outside = path.join(home, 'outside.png');
      fs.writeFileSync(imagePath, 'png');
      fs.writeFileSync(notePath, 'private');
      fs.writeFileSync(outside, 'png');
      fs.symlinkSync(outside, path.join(dir, 'escape.png'));
      fs.symlinkSync(notePath, path.join(dir, 'disguised.png'));
      const pipe = vi.fn();
      const stream = vi.spyOn(fs, 'createReadStream').mockReturnValue({ pipe } as unknown as fs.ReadStream);

      for (const target of [imagePath, `~/${path.relative(home, imagePath)}`]) {
        const res = mockRes();
        handleScreenshot(mockReq(target), res);
        expect(res.statusCode).toBe(0);
        expect(res.headers['Content-Type']).toBe('image/png');
      }
      expect(stream).toHaveBeenCalledTimes(2);
      expect(stream).toHaveBeenCalledWith(fs.realpathSync(imagePath));

      for (const name of ['notes.md', 'escape.png', 'disguised.png']) {
        const res = mockRes();
        handleScreenshot(mockReq(path.join(dir, name)), res);
        expect(res.statusCode).toBe(403);
      }
      const root = path.dirname(dir);
      const moved = path.join(home, 'moved-outside');
      fs.renameSync(root, moved);
      fs.symlinkSync(moved, root);
      const res = mockRes();
      handleScreenshot(mockReq(imagePath), res);
      expect(res.statusCode).toBe(403);
      expect(stream).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('denies traversal that escapes the screenshots dir', () => {
    const res = mockRes();
    handleScreenshot(mockReq('/fake/userdata/screenshots/../../etc/secret.png'), res);

    expect(res.statusCode).toBe(403);
  });
});
