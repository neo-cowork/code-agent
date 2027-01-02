import {
  resolveStageFollowCapture,
  resolveStageFollowPlan,
  type StageCssSize,
  type StageFollowPlan,
} from '@shared/utils/browserStageViewportFollow';

export type BrowserViewportPresetId = 'auto' | 'desktop' | 'tablet' | 'mobile';

interface BrowserViewportPresetDefinition {
  id: BrowserViewportPresetId;
  viewport: { width: number; height: number } | null;
}

export const BROWSER_VIEWPORT_PRESETS: readonly BrowserViewportPresetDefinition[] = [
  { id: 'auto', viewport: null },
  { id: 'desktop', viewport: { width: 1440, height: 900 } },
  { id: 'tablet', viewport: { width: 768, height: 1024 } },
  { id: 'mobile', viewport: { width: 390, height: 844 } },
] as const;

export function resolvePresetViewportPlan(
  presetId: BrowserViewportPresetId,
  stageSize: StageCssSize | null,
  devicePixelRatio: number,
): StageFollowPlan | null {
  const def = BROWSER_VIEWPORT_PRESETS.find((item) => item.id === presetId);
  if (!def || !def.viewport) {
    return stageSize ? resolveStageFollowPlan(stageSize, devicePixelRatio) : null;
  }
  return {
    viewport: { ...def.viewport },
    capture: resolveStageFollowCapture(def.viewport, devicePixelRatio),
  };
}
