import { requireSharp } from '../runtime/sharpRuntime';

export const PATCH_RADIUS_PX = 16;
const PATCH_MAX_MEAN_DELTA = 0.08;

type Rect = { left: number; top: number; width: number; height: number };
type Patch = { data: string; rect: Rect };
type Comparison =
  | { outcome: 'same' | 'different'; meanDelta: number }
  | { outcome: 'unavailable'; reason: 'image_component_missing' | 'image_decode_failed' };

/** Preserve the stateful adapter's 32px patch and its edge behavior. */
export function cuaTargetPatch(width: number, height: number, x: number, y: number): Rect {
  const left = Math.max(0, Math.floor(x - PATCH_RADIUS_PX));
  const top = Math.max(0, Math.floor(y - PATCH_RADIUS_PX));
  return {
    left,
    top,
    width: Math.min(PATCH_RADIUS_PX * 2, Math.floor(width - left)),
    height: Math.min(PATCH_RADIUS_PX * 2, Math.floor(height - top)),
  };
}

/** Compare in the original screenshot's sample grid, even if the live patch is larger. */
export async function compareCuaPatches(before: Patch, after: Patch): Promise<Comparison> {
  let sharp: ReturnType<typeof requireSharp>;
  try {
    sharp = requireSharp({ allowBareModule: true });
  } catch {
    return { outcome: 'unavailable', reason: 'image_component_missing' };
  }
  try {
    const { width, height } = before.rect;
    const read = (patch: Patch) => {
      const pixels = sharp(Buffer.from(patch.data, 'base64')).extract(patch.rect);
      if (patch.rect.width !== width || patch.rect.height !== height) {
        pixels.resize(width, height, { fit: 'fill' });
      }
      return pixels.removeAlpha().raw().toBuffer();
    };
    const [a, b] = await Promise.all([read(before), read(after)]);
    if (a.length === b.length && a.length > 0) {
      let delta = 0;
      for (let index = 0; index < a.length; index += 1) {
        delta += Math.abs((a[index] ?? 0) - (b[index] ?? 0));
      }
      const meanDelta = delta / (a.length * 255);
      return { outcome: meanDelta <= PATCH_MAX_MEAN_DELTA ? 'same' : 'different', meanDelta };
    }
  } catch {
    // Unreadable data or invalid extraction geometry is not proof of a change.
  }
  return { outcome: 'unavailable', reason: 'image_decode_failed' };
}
