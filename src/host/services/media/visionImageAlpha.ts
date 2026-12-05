import { createHash } from 'node:crypto';
import { VISION_IMAGE } from '../../../shared/constants/vision';
import type { ModelMessage } from '../../agent/loopTypes';
import { loadSharp, type SharpModule } from '../../runtime/sharpRuntime';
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

export async function flattenTransparentImagesInModelMessages(
  messages: ModelMessage[],
  remainingRequestBytes: number,
): Promise<void> {
  // The attachment budget already reserved the original base64 bytes.
  // Give newer images first use of the remaining headroom.
  let availableGrowth = Math.max(0, remainingRequestBytes);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!Array.isArray(message.content)) continue;

    for (const part of message.content) {
      const source = part.source;
      if (part.type !== 'image' || source?.type !== 'base64' || !supportsAlphaFlattening(source.media_type)) continue;

      const key = createHash('sha256').update(source.data).digest('hex');
      const cached = modelImageMemo.get(key);
      const pending = cached ?? flattenToPng(Buffer.from(source.data, 'base64'), source.media_type, 'model_messages')
        .then((png) => png ? png.toString('base64') : png);

      modelImageMemo.delete(key);
      modelImageMemo.set(key, pending);
      if (modelImageMemo.size > MODEL_IMAGE_MEMO_LIMIT) {
        const oldest = modelImageMemo.keys().next();
        if (!oldest.done) modelImageMemo.delete(oldest.value);
      }

      const png = await pending;
      if (png === undefined && modelImageMemo.get(key) === pending) modelImageMemo.delete(key);
      if (!png) continue;

      const growth = png.length - source.data.length + 'image/png'.length - source.media_type.length;
      if (growth > availableGrowth) {
        logger.warn('[model_messages] request-budget: forwarding original image', { mimeType: source.media_type });
        continue;
      }
      availableGrowth -= growth;
      part.source = { type: 'base64', media_type: 'image/png', data: png };
    }
  }
}
