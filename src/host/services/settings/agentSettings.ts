// ============================================================================
// 对话里可以改的设置清单（view_settings / change_setting 的单一真源）。
// 准入条件：改错了一眼看得出、能撤回、不花钱、不涉及权限/密钥/授权。名单外一律不给改，
// 启动目录（workspace.*）也不行：Neo 会自动加载该目录 HEARTBEAT.md 里的定时任务，等于免确认建任务。
// 权限档、放行规则、API Key、服务地址、授权同意永远不进这张表。
// ============================================================================
import { z } from 'zod';
import type { AppSettings } from '../../../shared/contract';
import { DEFAULT_PROVIDER, FONT_SIZE_PX, SEARCH_SOURCE_CATALOG } from '../../../shared/constants';
import { IMAGE_MODELS, VIDEO_MODELS } from '../../../shared/constants/visualModels';
import { VOICE_VOCABULARY_MAX_ENTRIES, VOICE_VOCABULARY_MAX_TERM_LENGTH } from '../../../shared/constants/voice';
import {
  KEYBINDING_DEFINITIONS,
  detectKeybindingConflicts,
  detectKeybindingSystemWarnings,
  getDefaultKeybinding,
  getKeybindingAccelerator,
  getKeybindingPlatformFromNodePlatform,
  isModifierOnlyAccelerator,
  mergeKeybindingsWithDefaults,
  normalizeAccelerator,
} from '../../../shared/keybindings';
import { resolveConfiguredDefaultProvider } from '../../../shared/modelDefaults';
import { buildRuntimeModelOptions, fallbackModelForProvider } from '../../../shared/modelRuntime';
import { deriveInterruptMode, deriveTurnDetection, deriveVadSensitivity } from '../../../shared/voiceSettingsDerivation';
import { visualProviderConfigured } from '../media/imageModelHealth';

type SettingsPatch = Partial<AppSettings>;

export interface AgentSetting {
  key: string;
  description: string;
  /** 给模型看的取值说明；依赖当前配置的（如可用模型）现算。 */
  allowed: (settings: AppSettings) => string;
  read: (settings: AppSettings) => unknown;
  /**
   * 校验并生成写入补丁；不合法抛 Error，message 直接回给模型。
   * restoring = 撤销：写回的是改动前读到的值，可能本来就不在可选名单里（自定义模型、已断开的模型、旧字号），不再按名单拦。
   */
  plan: (value: unknown, settings: AppSettings, restoring?: boolean) => SettingsPatch;
}

function choice<const T extends readonly [string | number, ...(string | number)[]]>(
  key: string,
  description: string,
  values: T,
  read: (settings: AppSettings) => unknown,
  patch: (value: T[number], settings: AppSettings) => unknown,
): AgentSetting {
  return {
    key,
    description,
    allowed: () => values.map((value) => JSON.stringify(value)).join(' | '),
    read,
    plan: (value, settings, restoring) => {
      if (!restoring && !(values as readonly unknown[]).includes(value)) {
        throw new Error(`${key} must be one of ${values.map((item) => JSON.stringify(item)).join(', ')}`);
      }
      return patch(value as T[number], settings) as SettingsPatch;
    },
  };
}

const SEARCH_SOURCE_IDS = SEARCH_SOURCE_CATALOG.map((source) => source.id);

function parseSourceIds(key: string, value: unknown): string[] {
  const parsed = z.array(z.string()).safeParse(value);
  const ids = parsed.success ? [...new Set(parsed.data)] : undefined;
  if (!ids || ids.some((id) => !SEARCH_SOURCE_IDS.includes(id))) {
    throw new Error(`${key} must be an array of: ${SEARCH_SOURCE_IDS.join(', ')}`);
  }
  return ids;
}

function readInterrupt(settings: AppSettings) {
  return deriveInterruptMode(settings.voice);
}
function readSensitivity(settings: AppSettings) {
  return deriveVadSensitivity(settings.voice);
}

function availableModels(settings: AppSettings): string[] {
  return buildRuntimeModelOptions(settings, undefined, { dedupeProviderGroups: false })
    .map((option) => `${option.provider}/${option.model}`);
}

function generationModel(
  field: 'defaultImageModelId' | 'defaultVideoModelId',
  description: string,
  catalog: ReadonlyArray<{ id: string; provider: string }>,
): AgentSetting {
  const key = `design.${field}`;
  const connected = () => catalog.filter((model) => visualProviderConfigured(model.provider)).map((model) => model.id);
  return {
    key,
    description,
    allowed: () => [...connected(), '"" (built-in default)'].join(' | '),
    read: (settings) => settings.design?.[field] ?? '',
    plan: (value, settings, restoring) => {
      if (!restoring && value !== '' && !connected().includes(value as string)) {
        throw new Error(`${key} must be a connected model: ${connected().join(', ') || '(none connected)'}, or "" for the built-in default. Connecting one, or choosing a custom one, is done in Settings > Models`);
      }
      return { design: { ...settings.design, [field]: value } } as SettingsPatch;
    },
  };
}

const keybindingPlatform = () => getKeybindingPlatformFromNodePlatform(process.platform);

const KEYBINDING_SETTINGS: AgentSetting[] = KEYBINDING_DEFINITIONS.filter((item) => item.configurable).map((item) => ({
  key: `keybindings.${item.id}`,
  description: `Keyboard shortcut (${item.scope})`,
  allowed: () => 'shortcut such as "Cmd+Shift+K", or null to turn it off',
  read: (settings) => getKeybindingAccelerator(settings.keybindings, item.id, keybindingPlatform()),
  plan: (value, settings) => {
    const platform = keybindingPlatform();
    if (value !== null && typeof value !== 'string') throw new Error('A shortcut must be a string such as "Cmd+Shift+K", or null');
    // 出厂默认值原样放行：「双击 Cmd」记作 Cmd+Cmd，规范化后只剩修饰键，会被误判成不完整
    const isDefault = value !== null && value === getDefaultKeybinding(item.id, platform)?.accelerator;
    const accelerator = value === null || isDefault ? value : normalizeAccelerator(value, platform);
    if (value !== null && !isDefault && (!accelerator || isModifierOnlyAccelerator(accelerator, platform))) {
      throw new Error(`"${value}" is not a complete shortcut; include a non-modifier key`);
    }
    const merged = mergeKeybindingsWithDefaults(settings.keybindings, platform);
    const next = {
      ...merged,
      bindings: { ...merged.bindings, [item.id]: { enabled: accelerator !== null, accelerator } },
    };
    const conflict = detectKeybindingConflicts(next, platform).find((entry) => entry.actionIds.includes(item.id));
    if (conflict) {
      const others = conflict.actionIds.filter((id) => id !== item.id).map((id) => `keybindings.${id}`);
      throw new Error(`${accelerator} is already used by ${others.join(', ')}; pick another shortcut or change that one first`);
    }
    if (detectKeybindingSystemWarnings(next, platform).some((warning) => warning.actionId === item.id)) {
      throw new Error(`${accelerator} is reserved by the operating system; pick another shortcut`);
    }
    return { keybindings: next };
  },
}));

export const AGENT_SETTINGS: readonly AgentSetting[] = [
  choice('ui.theme', 'App theme', ['light', 'dark', 'system', 'high-contrast-light', 'high-contrast-dark'],
    (settings) => settings.ui.theme, (theme) => ({ ui: { theme } })),
  choice('ui.fontSize', 'Interface font size in px (small / medium / large)',
    [FONT_SIZE_PX.small, FONT_SIZE_PX.medium, FONT_SIZE_PX.large],
    (settings) => settings.ui.fontSize, (fontSize) => ({ ui: { fontSize } })),
  choice('ui.language', 'Interface language', ['zh', 'en'],
    (settings) => settings.ui.language, (language) => ({ ui: { language } })),
  choice('ui.disclosureLevel', 'How much detail the interface shows', ['simple', 'standard', 'advanced', 'expert'],
    (settings) => settings.ui.disclosureLevel, (disclosureLevel) => ({ ui: { disclosureLevel } })),
  {
    key: 'models.default',
    description: 'Default chat model for new conversations, as "provider/model". Only models already connected can be chosen',
    allowed: (settings) => availableModels(settings).join(' | ') || '(no connected models)',
    read: (settings) => {
      const provider = resolveConfiguredDefaultProvider(settings.models, DEFAULT_PROVIDER);
      return `${provider}/${settings.models.providers[provider]?.model || fallbackModelForProvider(provider, settings)}`;
    },
    plan: (value, settings, restoring) => {
      const options = availableModels(settings);
      if (typeof value !== 'string' || (!restoring && !options.includes(value))) {
        throw new Error(`models.default must be a connected model: ${options.join(', ') || '(none connected)'}. Connecting a new one is done in Settings > Models`);
      }
      const split = value.indexOf('/');
      const provider = value.slice(0, split);
      return {
        models: { default: provider, defaultProvider: provider, providers: { [provider]: { model: value.slice(split + 1) } } },
      } as unknown as SettingsPatch;
    },
  },
  generationModel('defaultImageModelId', 'Default model for images generated on the design canvas. Not used by images generated directly in chat', IMAGE_MODELS),
  generationModel('defaultVideoModelId', 'Default model for videos generated on the design canvas. Not used by videos generated directly in chat', VIDEO_MODELS),
  {
    key: 'search.disabledSources',
    description: 'Web search sources that are turned off',
    allowed: () => `array of: ${SEARCH_SOURCE_IDS.join(', ')}`,
    read: (settings) => settings.search?.disabledSources ?? [],
    plan: (value) => {
      const disabledSources = parseSourceIds('search.disabledSources', value);
      if (disabledSources.length === SEARCH_SOURCE_IDS.length) throw new Error('At least one search source must stay on');
      return { search: { disabledSources } };
    },
  },
  {
    key: 'search.sourceOrder',
    description: 'Web search source priority, most preferred first; unlisted sources follow in built-in order',
    allowed: () => `array of: ${SEARCH_SOURCE_IDS.join(', ')}`,
    read: (settings) => settings.search?.sourceOrder ?? [],
    plan: (value) => ({ search: { sourceOrder: parseSourceIds('search.sourceOrder', value) } }),
  },
  choice('voice.live.speechRate', 'Speaking speed in voice calls', ['slow', 'normal', 'fast'],
    (settings) => settings.voice?.live?.speechRate ?? 'normal', (speechRate) => ({ voice: { live: { speechRate } } })),
  // 断句的运行时真源是 turnDetection，和界面两档必须一起写，否则存了不生效
  choice('voice.live.interrupt', 'Voice call turn-taking: server_vad = hands-free, manual = tap to talk', ['server_vad', 'manual'],
    readInterrupt, (interrupt, settings) => ({
      voice: { turnDetection: deriveTurnDetection(interrupt, readSensitivity(settings)), live: { interrupt } },
    })),
  choice('voice.live.vadSensitivity', 'How easily a voice call picks up speech; use low in noisy places', ['low', 'medium', 'high'],
    readSensitivity, (vadSensitivity, settings) => ({
      voice: { turnDetection: deriveTurnDetection(readInterrupt(settings), vadSensitivity), live: { vadSensitivity } },
    })),
  {
    key: 'voice.vocabulary',
    description: 'Names and terms voice recognition should get right. The array replaces the whole list, so include the existing terms',
    allowed: () => `array of up to ${VOICE_VOCABULARY_MAX_ENTRIES} strings, each up to ${VOICE_VOCABULARY_MAX_TERM_LENGTH} characters`,
    read: (settings) => settings.voice?.vocabulary ?? [],
    plan: (value) => {
      const parsed = z.array(z.string().trim().min(1).max(VOICE_VOCABULARY_MAX_TERM_LENGTH)).max(VOICE_VOCABULARY_MAX_ENTRIES).safeParse(value);
      if (!parsed.success) {
        throw new Error(`voice.vocabulary must be an array of up to ${VOICE_VOCABULARY_MAX_ENTRIES} non-empty strings of at most ${VOICE_VOCABULARY_MAX_TERM_LENGTH} characters`);
      }
      return { voice: { vocabulary: [...new Set(parsed.data)] } };
    },
  },
  choice('appshots.targetSession', 'Where a captured window goes: current conversation or a new one', ['current', 'new'],
    (settings) => settings.appshots?.targetSession ?? 'current', (targetSession) => ({ appshots: { targetSession } })),
  ...KEYBINDING_SETTINGS,
];

export function findAgentSetting(key: unknown): AgentSetting | undefined {
  return AGENT_SETTINGS.find((setting) => setting.key === key);
}
