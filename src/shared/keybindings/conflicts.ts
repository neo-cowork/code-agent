import { KEYBINDING_DEFINITIONS } from './actions';
import { getCurrentKeybindingPlatform, mergeKeybindingsWithDefaults } from './defaults';
import { normalizeAccelerator } from './normalize';
import type {
  KeybindingConflict,
  KeybindingDefinition,
  KeybindingPlatform,
  KeybindingSystemWarning,
  KeybindingsSettings,
} from './types';

const RESERVED_ACCELERATORS: Record<KeybindingPlatform, ReadonlySet<string>> = {
  darwin: new Set([
    'Cmd+Space',
    'Ctrl+Space',
    'Cmd+Tab',
    'Cmd+`',
    'Cmd+Shift+3',
    'Cmd+Shift+4',
    'Cmd+Shift+5',
    'Cmd+Alt+Escape',
  ]),
  win32: new Set([
    'Alt+Tab',
    'Ctrl+Alt+Delete',
    'Alt+F4',
  ]),
  linux: new Set([
    'Alt+Tab',
    'Ctrl+Alt+Delete',
    'Alt+F4',
  ]),
};

export function detectKeybindingConflicts(
  settings: KeybindingsSettings | undefined,
  platform: KeybindingPlatform = getCurrentKeybindingPlatform(),
  definitions: readonly KeybindingDefinition[] = KEYBINDING_DEFINITIONS
): KeybindingConflict[] {
  const merged = mergeKeybindingsWithDefaults(settings, platform);
  const buckets = new Map<string, KeybindingConflict>();

  for (const definition of definitions) {
    const binding = merged.bindings[definition.id];
    if (!binding?.enabled || !binding.accelerator) continue;
    const normalizedShortcut = normalizeAccelerator(binding.accelerator, platform);
    if (!normalizedShortcut) continue;
    const bucketKey = `${definition.scope}:${normalizedShortcut}`;
    const existing = buckets.get(bucketKey);
    if (existing) {
      existing.actionIds.push(definition.id);
    } else {
      buckets.set(bucketKey, {
        shortcut: binding.accelerator,
        normalizedShortcut,
        scope: definition.scope,
        actionIds: [definition.id],
      });
    }
  }

  return [...buckets.values()]
    .filter((bucket) => bucket.actionIds.length > 1);
}

export function detectKeybindingSystemWarnings(
  settings: KeybindingsSettings | undefined,
  platform: KeybindingPlatform = getCurrentKeybindingPlatform(),
  definitions: readonly KeybindingDefinition[] = KEYBINDING_DEFINITIONS
): KeybindingSystemWarning[] {
  const merged = mergeKeybindingsWithDefaults(settings, platform);
  const reserved = RESERVED_ACCELERATORS[platform];
  const warnings: KeybindingSystemWarning[] = [];

  for (const definition of definitions) {
    const binding = merged.bindings[definition.id];
    if (!binding?.enabled || !binding.accelerator) continue;
    const normalizedShortcut = normalizeAccelerator(binding.accelerator, platform);
    if (!normalizedShortcut) continue;
    if (!reserved.has(normalizedShortcut)) continue;
    warnings.push({
      actionId: definition.id,
      shortcut: binding.accelerator,
      normalizedShortcut,
    });
  }

  return warnings;
}
