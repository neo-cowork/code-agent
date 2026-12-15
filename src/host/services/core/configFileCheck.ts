// ============================================================================
// config.json 外部编辑的读入检查：类型不对 → 整份拒绝（调用方继续用上一份正确配置）；
// 字段名不认识 → 只提示不拒绝（旧版本留下的字段不能把用户锁在门外）。
// 只返回字段路径和类型名，绝不带值——配置里可能有密钥。
// ============================================================================
import type { AppSettings } from '../../../shared/contract';
import type { ConfigFileProblem } from '../../../shared/contract/settingsEvents';
import { DEFAULT_SETTINGS } from './configDefaults';

// Neo 从 Keychain 恢复设置时会写回的旧字段，不在 AppSettings 里，别当成用户拼错。
const LEGACY_TOP_LEVEL_KEYS = new Set(['maxTokens']);
/** Record<keyof …, true> 让 AppSettings 增删字段时这里编译不过，名单不会悄悄过期。 */
const TOP_LEVEL_KEYS: Record<keyof AppSettings, true> = {
  models: true, onboarding: true, search: true, shareService: true, cronCloud: true, design: true,
  voice: true, meeting: true, memory: true, timeouts: true, workspace: true, permissions: true,
  ui: true, cloud: true, guiAgent: true, mcp: true, connectors: true, session: true, model: true,
  supabase: true, cloudApi: true, langfuse: true, privacy: true, evaluation: true, pluginUi: true,
  sanitization: true, confirmationGate: true, budget: true, contextCompression: true, appshots: true,
  speech: true, keybindings: true, roleAssets: true, daemon: true, jev: true, hostHomeDir: true,
};
const UI_KEYS: Record<keyof AppSettings['ui'], true> = {
  theme: true, fontSize: true, language: true, disclosureLevel: true, developerMode: true,
};

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function collectTypeProblems(
  expected: object,
  actual: Record<string, unknown>,
  path: string,
  problems: ConfigFileProblem[],
): void {
  for (const [key, reference] of Object.entries(expected)) {
    const value = actual[key];
    // 缺省 = 用默认值；null 在多处是合法的「显式清除」。
    if (value === undefined || value === null || reference === undefined || reference === null) continue;
    const fieldPath = path ? `${path}.${key}` : key;
    if (kindOf(value) !== kindOf(reference)) {
      problems.push({ kind: 'type', path: fieldPath, expected: kindOf(reference), actual: kindOf(value) });
    } else if (kindOf(reference) === 'object') {
      collectTypeProblems(reference as object, value as Record<string, unknown>, fieldPath, problems);
    }
  }
}

/** 以出厂默认值的形状为准；默认值里没有的可选字段不在类型检查范围内。 */
export function checkConfigFile(loaded: Record<string, unknown>): ConfigFileProblem[] {
  const problems: ConfigFileProblem[] = [];
  collectTypeProblems(DEFAULT_SETTINGS, loaded, '', problems);
  for (const key of Object.keys(loaded)) {
    if (!Object.hasOwn(TOP_LEVEL_KEYS, key) && !LEGACY_TOP_LEVEL_KEYS.has(key)) problems.push({ kind: 'unknown', path: key });
  }
  if (kindOf(loaded.ui) === 'object') {
    for (const key of Object.keys(loaded.ui as object)) {
      if (!Object.hasOwn(UI_KEYS, key)) problems.push({ kind: 'unknown', path: `ui.${key}` });
    }
  }
  return problems;
}
