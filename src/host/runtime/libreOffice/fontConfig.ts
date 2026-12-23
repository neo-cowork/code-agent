import fs from 'node:fs';
import { MAC_FONT_CONFIGS } from '../../../shared/constants/presentationPreview';

// The macOS headless converter may otherwise substitute empty glyphs for CJK text.
export function resolveOfficeFontConfig(env: NodeJS.ProcessEnv): string | undefined {
  if (process.platform !== 'darwin' || env.FONTCONFIG_FILE) return undefined;
  return MAC_FONT_CONFIGS.find(file => fs.existsSync(file));
}
