import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { buildMultimodalContent } from '../../../../../src/host/agent/messageHandling/converter';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { loadSharp } from '../../../../../src/host/runtime/sharpRuntime';
import {
  flattenImageAlphaForVision,
  flattenTransparentImagesInModelMessages,
} from '../../../../../src/host/services/media/visionImageAlpha';
import { executeImageAnalyze } from '../../../../../src/host/tools/modules/network/imageAnalyze';
import { VISION_IMAGE } from '../../../../../src/shared/constants/vision';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../../src/host/services/infra/logger')>();
  return {
    ...original,
    createLogger: (...args: Parameters<typeof original.createLogger>) => {
      const logger = original.createLogger(...args);
      if (args[0] === 'VisionImageAlpha') logger.warn = warn;
      return logger;
    },
  };
});

vi.mock('../../../../../src/host/runtime/sharpRuntime', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../../src/host/runtime/sharpRuntime')>();
  return { ...original, loadSharp: vi.fn(original.loadSharp) };
});

vi.mock('../../../../../src/host/services', () => ({
  getConfigService: () => ({ getApiKey: () => 'test-zhipu-key' }),
}));

let transparentPng: Buffer;

beforeAll(async () => {
  const mark = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="150" height="72">
      <text x="10" y="29" font-size="18" fill="black">NORTHWIND</text>
      <rect x="10" y="40" width="130" height="14" fill="black"/>
    </svg>
  `);
  transparentPng = await sharp(mark).png().toBuffer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function expectWhiteBackgroundAndBlackBar(bytes: Buffer): Promise<void> {
  expect((await sharp(bytes).metadata()).hasAlpha).toBe(false);
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  expect(info.channels).toBe(3);
  expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);
  const barOffset = (45 * info.width + 40) * info.channels;
  expect([...data.subarray(barOffset, barOffset + 3)]).toEqual([0, 0, 0]);
}

it('preserves opaque PNG and JPEG bytes', async () => {
  const rgb = { create: { width: 12, height: 12, channels: 3 as const, background: 'white' } };
  const png = await sharp(rgb).png().toBuffer();
  const jpeg = await sharp(rgb).jpeg().toBuffer();

  for (const [bytes, mimeType] of [[png, 'image/png'], [jpeg, 'image/jpeg']] as const) {
    const result = await flattenImageAlphaForVision(bytes, mimeType);
    expect(result.bytes.equals(bytes)).toBe(true);
    expect(result.bytes).toBe(bytes);
    expect(result.mimeType).toBe(mimeType);
    expect(result.flattened).toBe(false);
  }
});

it('flattens alpha WebP and palette PNG to opaque RGB PNG', async () => {
  const webp = await sharp(transparentPng).webp({ lossless: true }).toBuffer();
  const palettePng = await sharp(transparentPng).png({ palette: true }).toBuffer();

  for (const [bytes, mimeType] of [[webp, 'image/webp'], [palettePng, 'image/png']] as const) {
    const result = await flattenImageAlphaForVision(bytes, mimeType);
    expect(result.mimeType).toBe('image/png');
    expect(result.flattened).toBe(true);
    await expectWhiteBackgroundAndBlackBar(result.bytes);
  }
});

it('sends white-backed PNG bytes from a real file through image_analyze', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-image-alpha-'));
  try {
    const imagePath = join(dir, 'northwind.png');
    await writeFile(imagePath, transparentPng);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ choices: [{ message: { content: 'NORTHWIND' } }] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const ctx = {
      sessionId: 'image-alpha-test',
      workingDir: dir,
      abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: vi.fn(),
    } as unknown as ToolContext;
    const result = await executeImageAnalyze(
      { path: imagePath, prompt: 'What does the logo say?' },
      ctx,
      async () => ({ allow: true }),
    );

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const url: string = request.messages[0].content.find(
      (part: { type: string }) => part.type === 'image_url',
    ).image_url.url;
    expect(url).toMatch(/^data:image\/png;base64,/);
    await expectWhiteBackgroundAndBlackBar(Buffer.from(url.split(',')[1], 'base64'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('flattens converter output in place and reuses the result for rebuilt history', async () => {
  const originalData = transparentPng.toString('base64');
  const makeContent = () => buildMultimodalContent('What does the logo say?', [{
    id: 'northwind',
    type: 'image',
    category: 'image',
    name: 'northwind.png',
    size: transparentPng.length,
    mimeType: 'image/png',
    data: `data:image/png;base64,${originalData}`,
  }]);
  const content = makeContent();
  const messages = [{ role: 'user', content }, { role: 'user', content: makeContent() }];
  expect(content.find((part) => part.type === 'image')?.source?.data).toBe(originalData);
  vi.mocked(loadSharp).mockClear();
  await flattenTransparentImagesInModelMessages(messages, 1_000_000);

  expect(messages[0].content).toBe(content);
  expect(loadSharp).toHaveBeenCalledTimes(1);
  const firstImage = content.find((part) => part.type === 'image')?.source;
  expect(firstImage?.media_type).toBe('image/png');
  await expectWhiteBackgroundAndBlackBar(Buffer.from(firstImage?.data ?? '', 'base64'));
  expect(messages[1].content.find((part) => part.type === 'image')?.source).toEqual(firstImage);
});

it('keeps the original history payload when a flattened image would exceed the request budget', async () => {
  const webp = await sharp(transparentPng).webp({ lossless: true }).toBuffer();
  const source = { type: 'base64' as const, media_type: 'image/webp', data: webp.toString('base64') };
  const messages = [{ role: 'user', content: [{ type: 'image' as const, source }] }];

  const result = await flattenImageAlphaForVision(webp, 'image/webp');
  expect(result.bytes.length).toBeGreaterThan(webp.length);
  await flattenTransparentImagesInModelMessages(messages, 0);
  expect(messages[0].content[0].source).toBe(source);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('request-budget'), { mimeType: 'image/webp' });

  await flattenTransparentImagesInModelMessages(messages, result.bytes.length * 2);
  expect(messages[0].content[0].source.media_type).toBe('image/png');
});

it('does not introduce an over-budget per-image payload', async () => {
  const width = 1600;
  const height = 1600;
  const pixels = randomBytes(width * height * 4);
  for (let index = 3; index < pixels.length; index += 4) pixels[index] = 240;
  const webp = await sharp(pixels, { raw: { width, height, channels: 4 } }).webp().toBuffer();
  const flattened = await sharp(webp).flatten({ background: '#ffffff' }).png().toBuffer();
  expect(webp.length).toBeLessThan(VISION_IMAGE.MAX_BYTES);
  expect(flattened.length).toBeGreaterThan(VISION_IMAGE.MAX_BYTES);

  const result = await flattenImageAlphaForVision(webp, 'image/webp');
  expect(result.bytes).toBe(webp);
  expect(result.mimeType).toBe('image/webp');
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('per-image-budget'),
    { mimeType: 'image/webp', width, height },
  );
});

it('returns the original bytes and warns when sharp is unavailable', async () => {
  vi.mocked(loadSharp).mockReturnValueOnce({ ok: false, missingPackage: true });
  const result = await flattenImageAlphaForVision(transparentPng, 'image/png');

  expect(result).toEqual({ bytes: transparentPng, mimeType: 'image/png', flattened: false });
  expect(result.bytes).toBe(transparentPng);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('sharp-unavailable'), { mimeType: 'image/png' });
});

it('returns undecodable bytes and warns with a distinct reason', async () => {
  const bytes = Buffer.from('invalid PNG');
  const result = await flattenImageAlphaForVision(bytes, 'image/png');

  expect(result.bytes).toBe(bytes);
  expect(result.flattened).toBe(false);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('decode-failed'), { mimeType: 'image/png' });
});

function imageMessage(mediaType: string, bytes: Buffer) {
  const source = { type: 'base64' as const, media_type: mediaType, data: bytes.toString('base64') };
  return { role: 'user', content: [{ type: 'image' as const, source }] };
}

it('renders model SVG on white with a green circle on the left and orange triangle on the right', async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">
    <circle cx="25" cy="25" r="20" fill="green"/>
    <polygon points="75,5 55,45 95,45" fill="orange"/>
  </svg>`);
  const message = imageMessage('image/svg+xml', svg);
  await flattenTransparentImagesInModelMessages([message], 100_000);
  const { source } = message.content[0];
  expect(source.media_type).toBe('image/png');
  const image = sharp(Buffer.from(source.data, 'base64'));
  expect(await image.metadata()).toMatchObject({ format: 'png', hasAlpha: false });
  const rgb = await image.raw().toBuffer();
  const pixel = (x: number, y: number) => [...rgb.subarray((100 * y + x) * 3, (100 * y + x) * 3 + 3)];
  expect(pixel(0, 0)).toEqual([255, 255, 255]);
  expect(pixel(25, 25)).toEqual([0, 128, 0]);
  expect(pixel(75, 25)).toEqual([255, 165, 0]);
});

it.skipIf(process.platform !== 'darwin')('converts real HEIC and HEIF model parts to PNG via sips', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-heic-test-'));
  try {
    const input = join(dir, 'sign.png');
    const output = join(dir, 'sign.heic');
    await sharp({ create: { width: 128, height: 96, channels: 3, background: 'red' } }).png().toFile(input);
    execFileSync('sips', ['-s', 'format', 'heic', input, '--out', output]);
    const bytes = await readFile(output);
    const messages = ['image/heic', 'image/heif'].map(type => imageMessage(type, bytes));
    await flattenTransparentImagesInModelMessages(messages, 100_000);
    for (const message of messages) {
      const { source } = message.content[0];
      expect(source.media_type).toBe('image/png');
      expect(await sharp(Buffer.from(source.data, 'base64')).metadata())
        .toMatchObject({ format: 'png', width: 128, height: 96 });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  ['image/svg+xml', 'decode-failed'],
  ['image/heif', 'decode-failed'],
  ['image/svg+xml', 'sharp-unavailable'],
  ['image/svg+xml', 'request-budget'],
])('replaces unsupported %s with resend instructions on %s', async (type, reason) => {
  const bytes = Buffer.from(reason === 'decode-failed' ? 'invalid' :
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"/>');
  if (reason === 'sharp-unavailable') vi.mocked(loadSharp).mockReturnValueOnce({ ok: false });
  const message = imageMessage(type, bytes);
  await flattenTransparentImagesInModelMessages([message], 0);
  expect(message.content).toEqual([{ type: 'text', text: expect.stringMatching(/could not be opened.*their language.*JPEG or PNG/) }]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason), { mimeType: type });
});
