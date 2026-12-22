import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VISION_IMAGE } from '../../../shared/constants/vision';
import type { ModelMessage } from '../../agent/loopTypes';
import { loadSharp, type SharpModule } from '../../runtime/sharpRuntime';
import { decodeHeic } from '../../tools/media/systemImageDecode';
import { createLogger } from '../infra/logger';

const logger = createLogger('VisionImageAlpha');
const MODEL_IMAGE_MEMO_LIMIT = 32;
const modelImageMemo = new Map<string, Promise<string | null | undefined>>();

type VisionSite = 'image_analyze' | 'model_messages';

function supportsAlphaFlattening(mimeType: string): boolean {
  return mimeType === 'image/png' || mimeType === 'image/webp';
}

// A missing result indicates a failure, so the next request can retry.
async function flattenToPng(bytes: Buffer, mimeType: string, site: VisionSite): Promise<Buffer | null | undefined> {
  let sharp: SharpModule | undefined;
  try {
    sharp = loadSharp().sharp;
    if (!sharp) {
      logger.warn(`[${site}] sharp-unavailable: forwarding original image`, { mimeType });
      return undefined;
    }

    const image = sharp(bytes);
    const { hasAlpha, width, height } = await image.metadata();
    if (!hasAlpha) return null;

    const png = await image.flatten({ background: '#ffffff' }).png().toBuffer();
    // Allow already-admitted large inputs to get smaller, but never grow them
    // past the vision limit.
    if (png.length > Math.max(bytes.length, VISION_IMAGE.MAX_BYTES)) {
      logger.warn(`[${site}] per-image-budget: forwarding original image`, { mimeType, width, height });
      return null;
    }
    logger.info(`[${site}] flattened image alpha onto white`, { mimeType, width, height });
    return png;
  } catch {
    const reason = sharp ? 'decode-failed' : 'sharp-unavailable';
    logger.warn(`[${site}] ${reason}: forwarding original image`, { mimeType });
    return undefined;
  }
}

export async function flattenImageAlphaForVision(bytes: Buffer, mimeType: string) {
  const png = supportsAlphaFlattening(mimeType) ? await flattenToPng(bytes, mimeType, 'image_analyze') : null;
  return png
    ? { bytes: png, mimeType: 'image/png', flattened: true }
    : { bytes, mimeType, flattened: false };
}

const MODEL_CONVERSION_TYPES = new Set(['image/heic', 'image/heif', 'image/svg+xml']);
const IMAGE_OPEN_ERROR = 'This image could not be opened. Tell the user in their language, in one sentence, to resend it as a JPEG or PNG. Omit technical details.';

async function heicToPng(bytes: Buffer): Promise<Buffer> {
  if (process.platform !== 'darwin') throw new Error('HEIC_DECODE_UNAVAILABLE');
  const dir = await mkdtemp(join(tmpdir(), 'vision-heic-'));
  try {
    const input = join(dir, 'image.heic');
    const output = join(dir, 'image.png');
    await writeFile(input, bytes);
    await decodeHeic(input, output, 'png');
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function convertForModel(bytes: Buffer, mimeType: string): Promise<Buffer | undefined> {
  let sharp: SharpModule | undefined;
  try {
    sharp = loadSharp().sharp;
    if (!sharp) {
      logger.warn('[model_messages] sharp-unavailable: replacing image with text', { mimeType });
      return undefined;
    }
    // SVG must have no filesystem base for resolving local references.
    const input = mimeType === 'image/svg+xml' ? bytes : await heicToPng(bytes);
    const { data: png, info: { width, height } } = await sharp(input)
      .resize(VISION_IMAGE.MAX_EDGE_PX, VISION_IMAGE.MAX_EDGE_PX, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .png()
      .toBuffer({ resolveWithObject: true });
    if (png.length > Math.max(bytes.length, VISION_IMAGE.MAX_BYTES)) {
      logger.warn('[model_messages] request-budget: replacing image with text', { mimeType, limit: 'per-image' });
      return undefined;
    }
    logger.info(`[model_messages] converted image for model from=${mimeType} to=image/png width=${width} height=${height}`);
    return png;
  } catch {
    const reason = sharp ? 'decode-failed' : 'sharp-unavailable';
    logger.warn(`[model_messages] ${reason}: replacing image with text`, { mimeType });
    return undefined;
  }
}

export async function flattenTransparentImagesInModelMessages(
  messages: Pick<ModelMessage, 'content'>[],
  remainingRequestBytes: number,
) {
  let total = 0;
  let flattened = 0;
  // The attachment budget already reserved the original base64 bytes.
  // Give newer images first use of the remaining headroom.
  let availableGrowth = Math.max(0, remainingRequestBytes);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!Array.isArray(message.content)) continue;

    for (const [partIndex, part] of message.content.entries()) {
      const source = part.source;
      if (part.type !== 'image' || source?.type !== 'base64') continue;
      total++;
      const mustConvert = MODEL_CONVERSION_TYPES.has(source.media_type);
      if (!mustConvert && !supportsAlphaFlattening(source.media_type)) continue;

      const key = createHash('sha256').update(source.media_type).update(':').update(source.data).digest('hex');
      const cached = modelImageMemo.get(key);
      const pending = cached ?? (mustConvert
        ? convertForModel(Buffer.from(source.data, 'base64'), source.media_type)
        : flattenToPng(Buffer.from(source.data, 'base64'), source.media_type, 'model_messages'))
        .then((png) => png ? png.toString('base64') : png);

      modelImageMemo.delete(key);
      modelImageMemo.set(key, pending);
      if (modelImageMemo.size > MODEL_IMAGE_MEMO_LIMIT) {
        const oldest = modelImageMemo.keys().next();
        if (!oldest.done) modelImageMemo.delete(oldest.value);
      }

      const png = await pending;
      if (png === undefined && modelImageMemo.get(key) === pending) modelImageMemo.delete(key);
      if (!png) {
        if (mustConvert) message.content[partIndex] = { type: 'text', text: IMAGE_OPEN_ERROR };
        continue;
      }

      const growth = png.length - source.data.length + 'image/png'.length - source.media_type.length;
      if (growth > availableGrowth) {
        const action = mustConvert ? 'replacing image with text' : 'forwarding original image';
        logger.warn(`[model_messages] request-budget: ${action}`, { mimeType: source.media_type });
        if (mustConvert) message.content[partIndex] = { type: 'text', text: IMAGE_OPEN_ERROR };
        continue;
      }
      availableGrowth -= growth;
      if (!mustConvert) flattened++;
      part.source = { type: 'base64', media_type: 'image/png', data: png };
    }
  }
  return { flattened, total };
}
