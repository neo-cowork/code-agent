import { execFileSync } from 'child_process';
import { mkdtemp, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { imageProcessModule } from '../../../../../src/host/plugins/builtin/imageProcess/imageProcess';
import { requireSharp } from '../../../../../src/host/runtime/sharpRuntime';
import { decodeHeic } from '../../../../../src/host/tools/media/systemImageDecode';

vi.mock('../../../../../src/host/tools/media/systemImageDecode', { spy: true });

const sharp = requireSharp();
const RED = { r: 255, g: 0, b: 0 };
const SVG_START = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">';

describe('image_process special inputs', () => {
  let workingDir: string;

  beforeEach(async () => {
    workingDir = await mkdtemp(path.join(tmpdir(), 'image-process-test-'));
  });

  afterEach(async () => {
    vi.mocked(decodeHeic).mockReset();
    vi.unstubAllGlobals();
    await rm(workingDir, { recursive: true, force: true });
  });

  async function execute(args: Record<string, unknown>) {
    const ctx = {
      workingDir,
      sessionId: 'test-session',
      abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: vi.fn(),
    } as unknown as ToolContext;
    const handler = await imageProcessModule.createHandler();
    return handler.execute(args, ctx, async () => ({ allow: true }));
  }

  function writeRedPng() {
    return sharp({ create: { width: 16, height: 16, channels: 3, background: RED } })
      .png()
      .toFile(path.join(workingDir, 'red.png'));
  }

  it('converts a real SVG to PNG by default', async () => {
    await writeFile(path.join(workingDir, 'logo.SVG'), `${SVG_START}<rect width="16" height="16" fill="blue"/></svg>`);

    const result = await execute({ input_path: 'logo.SVG', action: 'convert' });

    expect(result).toMatchObject({ ok: true, meta: { fileName: 'logo_convert.png', format: 'png' } });
    expect(result.meta).not.toHaveProperty('externalRefsIgnored');
    expect(await sharp(path.join(workingDir, 'logo_convert.png')).metadata()).toMatchObject({
      format: 'png', width: 16, height: 16,
    });
  });

  it('returns promptly when an svg tag never closes', async () => {
    await writeFile(path.join(workingDir, 'open-tag.svg'), `<${'a'.repeat(80_000)}`);

    const started = Date.now();
    const result = await execute({ input_path: 'open-tag.svg', action: 'convert' });

    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.ok).toBe(false);
  });

  it('counts only real external hrefs outside comments and data urls', async () => {
    await writeRedPng();
    await writeFile(path.join(workingDir, 'logo.svg'), `<?xml version="1.0"?>
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="16" height="16">
        <!-- <image href="red.png"/> -->
        <![CDATA[ <image href="red.png"/> ]]>
        <image href="#icon"/>
        <image href="data:image/png;base64,aaaa"/>
        <image href=" DATA:image/png,xx"/>
        <image xlink:href="red.png" width="16" height="16"/>
        <rect width="16" height="16" fill="blue"/>
      </svg>`);

    const result = await execute({ input_path: 'logo.svg', action: 'convert' });

    expect(result).toMatchObject({
      ok: true,
      output: expect.stringContaining('1 referenced external image was not loaded.'),
      meta: { externalRefsIgnored: 1 },
    });
    const pixels = await sharp(path.join(workingDir, 'logo_convert.png')).removeAlpha().raw().toBuffer();
    expect([...pixels.subarray(0, 3)]).toEqual([0, 0, 255]);
  });

  it('ignores an SVG image pointing to a neighboring red PNG', async () => {
    await writeRedPng();
    await writeFile(path.join(workingDir, 'logo.svg'), `${SVG_START}
      <rect width="16" height="16" fill="blue"/>
      <image href="red.png" width="16" height="16"/>
    </svg>`);

    const result = await execute({ input_path: 'logo.svg', action: 'convert' });

    expect(result).toMatchObject({
      ok: true,
      output: expect.stringContaining('1 referenced external image was not loaded.'),
      meta: { externalRefsIgnored: 1 },
    });
    const pixels = await sharp(path.join(workingDir, 'logo_convert.png')).removeAlpha().raw().toBuffer();
    expect([...pixels.subarray(0, 3)]).toEqual([0, 0, 255]);
  });

  it.skipIf(process.platform !== 'darwin')('converts a real HEIC to PNG with the macOS decoder', async () => {
    await writeRedPng();
    execFileSync('sips', ['-s', 'format', 'heic', path.join(workingDir, 'red.png'), '--out', path.join(workingDir, 'photo.HEIC')]);

    const result = await execute({ input_path: 'photo.HEIC', action: 'resize', width: 8 });

    expect(result).toMatchObject({ ok: true, meta: { fileName: 'photo_resize.png', format: 'png' } });
    expect(await sharp(path.join(workingDir, 'photo_resize.png')).metadata()).toMatchObject({
      format: 'png', width: 8, height: 8,
    });
  });

  it('returns recovery guidance and removes partial output after an injected sips failure', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    await writeFile(path.join(workingDir, 'broken.heif'), '');
    const decoder = vi.mocked(decodeHeic).mockImplementationOnce(async (_input, output) => {
      await writeFile(output, 'partial output');
      throw new Error(`raw stderr: decoder failed for ${output}`);
    });

    const result = await execute({ input_path: 'broken.heif', action: 'convert' });

    expect(result).toEqual({
      ok: false,
      code: 'IMAGE_DECODE_UNAVAILABLE',
      error: 'Tell the user in their language, in one sentence, that the photo could not be opened and they can resend it as a JPEG from their iPhone (Most Compatible) or export it as a PNG using File → Export in Preview. Omit technical details.',
    });
    expect(decoder).toHaveBeenCalledOnce();
    const [, output] = decoder.mock.calls[0];
    await expect(stat(path.dirname(output))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
