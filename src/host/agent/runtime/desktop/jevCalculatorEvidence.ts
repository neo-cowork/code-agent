import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComputerUseElementViewV1, ComputerUseStateViewV1 } from '../../../../shared/contract/desktop';
import { DEFAULT_LANGUAGES, findVisionOcrBinary, runVisionOcr } from '../../../plugins/builtin/computerUse/visionOcr';

const BUTTON_TASK = /^(?:In Calculator,\s*)?(?:click|press|tap) (?:the )?(?:button labeled |key labeled )?([0-9]|Add|Subtract|Multiply|Divide)(?: key| button)?(?: once)?(?: in Calculator)?\.?(?: Keep [\p{L}\p{N} ._-]+? in front\.)?(?: Operate only on this target window\.)?$/iu;
const OPERATORS: Readonly<Record<string, string>> = {
  add: '+', subtract: '−', multiply: '×', divide: '÷',
};
const READOUT = /^[-−]?[\d,.]+(?:[+−×÷][-−]?[\d,.]+)*[+−×÷]?$/;

export function calculatorButton(task: string): string | undefined {
  return BUTTON_TASK.exec(task)?.[1]?.toLowerCase();
}

function normalizeReadout(text: string): string {
  return text.replace(/[\s,]/g, '');
}

function uniqueReadout(values: string[]): string | null {
  const distinct = new Set(values.map(normalizeReadout));
  if (distinct.size !== 1) return null;
  const [value] = distinct;
  return value && READOUT.test(value) ? value : null;
}

function isDisplayRegion(y: number, height: number, top: number, bottom: number): boolean {
  return y >= top && height > 0 && y + height <= bottom;
}

function displayGeometry(state: ComputerUseStateViewV1) {
  const frame = state.elements.find((element) => element.role === 'AXWindow')?.frame;
  if (!frame || frame.height <= 0 || frame.width <= 0) return undefined;
  const keyRows = state.elements.flatMap((element) =>
    element.role === 'AXButton' && /^(?:[0-9]|delete|clear|percent|divide)$/i.test(element.label ?? '')
      && element.frame && element.frame.y > frame.y
      && element.frame.x >= frame.x && element.frame.x < frame.x + frame.width
      ? [element.frame.y - frame.y]
      : []);
  const bottom = Math.min(...keyRows);
  const toolbar = state.elements.find((element) => element.role === 'AXToolbar')?.frame;
  const top = toolbar ? Math.max(0, toolbar.y + toolbar.height - frame.y) : 0;
  return bottom > top && bottom < frame.height ? { frame, top, bottom } : undefined;
}

function isReadoutElement(element: ComputerUseElementViewV1): boolean {
  return ['AXStaticText', 'AXTextField', 'AXValueIndicator'].includes(element.role)
    && /^(?:calculator )?(?:display|result|readout|expression)$/i.test(element.label ?? '');
}

export async function calculatorReadout(
  state: ComputerUseStateViewV1,
  image: string | undefined,
  signal: AbortSignal,
): Promise<string | null> {
  if (state.degraded || signal.aborted) return null;
  const geometry = displayGeometry(state);
  const fields = state.elements.filter((element) => {
    if (!isReadoutElement(element) || !element.frame || !geometry) return false;
    const { frame, top, bottom } = geometry;
    return element.frame.x >= frame.x
      && element.frame.x + element.frame.width <= frame.x + frame.width
      && isDisplayRegion(element.frame.y - frame.y, element.frame.height, top, bottom);
  });
  const axValues = fields.flatMap(({ value }) => typeof value === 'string' && value.trim() ? [value] : []);
  if (axValues.length) return uniqueReadout(axValues);

  const bytes = /^data:image\/(?:png|jpeg);base64,([a-z0-9+/=]+)$/i.exec(image ?? '')?.[1];
  if (!bytes || !geometry || !state.screenshotId || signal.aborted) return null;
  const binary = findVisionOcrBinary();
  if (!binary) return null;
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), 'neo-calculator-'));
    const path = join(folder, 'window-image');
    await writeFile(path, Buffer.from(bytes, 'base64'), { mode: 0o600 });
    if (signal.aborted) return null;
    const result = await runVisionOcr(binary, path, DEFAULT_LANGUAGES, signal);
    const size = result.imageSize;
    if (!result.ok || !size || size.width !== state.screenshotWidth || size.height !== state.screenshotHeight) return null;
    const scale = size.height / geometry.frame.height;
    return uniqueReadout((result.regions ?? [])
      .filter(({ boundingBox: box }) => isDisplayRegion(box.y, box.height, geometry.top * scale, geometry.bottom * scale)
        && box.x >= 0 && box.x + box.width <= size.width)
      .map(({ text }) => text));
  } catch {
    return null;
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

export function calculatorExpectedReadout(previous: string | null, button: string): string | null {
  if (previous === null) return null;
  if (/^\d$/.test(button)) {
    const expected = previous === '0' ? button : previous + button;
    return expected !== previous ? expected : null;
  }
  const operator = OPERATORS[button];
  if (!operator || /[+−×÷]$/.test(previous)) return null;
  return previous + operator;
}
