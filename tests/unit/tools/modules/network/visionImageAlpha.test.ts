import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
  await flattenTransparentImagesInModelMessages(messages);

  expect(messages[0].content).toBe(content);
  expect(loadSharp).toHaveBeenCalledTimes(1);
  const firstImage = content.find((part) => part.type === 'image')?.source;
  expect(firstImage?.media_type).toBe('image/png');
  await expectWhiteBackgroundAndBlackBar(Buffer.from(firstImage?.data ?? '', 'base64'));
  expect(messages[1].content.find((part) => part.type === 'image')?.source).toEqual(firstImage);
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
