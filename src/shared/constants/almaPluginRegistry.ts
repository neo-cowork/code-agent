// ============================================================================
// Alma Plugin Registry - featured plugin mapping for code-agent
// ============================================================================
// Alma plugin registry exposes ui/theme/provider plugin types. code-agent
// installs those entries as managed plugin assets first; runtime execution,
// theme injection, and provider OAuth stay behind their dedicated surfaces.
// ============================================================================

import { ALMA_PLUGIN_COPY } from '../i18n/almaCatalogCopy';

export const ALMA_PLUGIN_REGISTRY_REVIEWED_AT = '2026-06-13';

type AlmaPluginKind = 'ui' | 'theme' | 'provider' | 'command';

export type AlmaPluginRecommendationTier =
  | 'default_visible'
  | 'conditional'
  | 'not_default';

export interface AlmaFeaturedPluginEntry {
  id: string;
  name: string;
  kind: AlmaPluginKind;
  author: string;
  featured: true;
  recommendationTier: AlmaPluginRecommendationTier;
  codeAgentStatus: string;
  riskNote: string;
}

export interface AlmaPluginRegistryPayload {
  version?: string;
  plugins?: AlmaPluginRegistryItem[];
}

interface AlmaPluginRegistryItem {
  id?: string;
  name?: string;
  type?: string | string[];
  author?: string | { name?: string; email?: string; url?: string };
  featured?: boolean;
  description?: string;
  version?: string;
  repository?: string;
  path?: string;
  commands?: string[];
}

export interface AlmaPluginSlashCommandCandidate {
  id: string;
  name: string;
  commands: string[];
}

type AlmaPluginAdapterSurface =
  | 'status_bar'
  | 'theme'
  | 'provider'
  | 'slash_command';

type AlmaPluginInstallability =
  | 'reference_only'
  | 'managed_ui_asset'
  | 'managed_theme_asset'
  | 'managed_provider_asset'
  | 'managed_command_asset';

export interface AlmaPluginCodeAgentAdapterSpec {
  id: string;
  name: string;
  kind: AlmaPluginKind;
  surface: AlmaPluginAdapterSurface;
  installability: AlmaPluginInstallability;
  canInstall: boolean;
  canExposeInSlash: boolean;
  requiredRuntimeCapabilities: string[];
  unsupportedReason: string;
}

export const ALMA_FEATURED_PLUGIN_REGISTRY: AlmaFeaturedPluginEntry[] = [
  {
    id: 'token-counter',
    name: 'Token Counter',
    kind: 'ui',
    author: 'Alma Team',
    featured: true,
    recommendationTier: 'default_visible',
    codeAgentStatus: ALMA_PLUGIN_COPY.featuredStatus.tokenCounter,
    riskNote: ALMA_PLUGIN_COPY.riskNote.ui,
  },
  {
    id: 'catppuccin-theme',
    name: 'Catppuccin Theme',
    kind: 'theme',
    author: 'Alma Team',
    featured: true,
    recommendationTier: 'conditional',
    codeAgentStatus: ALMA_PLUGIN_COPY.featuredStatus.catppuccinTheme,
    riskNote: ALMA_PLUGIN_COPY.riskNote.theme,
  },
  {
    id: 'openai-codex-auth',
    name: 'OpenAI Codex Auth',
    kind: 'provider',
    author: 'Alma Community',
    featured: true,
    recommendationTier: 'conditional',
    codeAgentStatus: ALMA_PLUGIN_COPY.featuredStatus.openaiCodexAuth,
    riskNote: ALMA_PLUGIN_COPY.riskNote.providerOAuth,
  },
  {
    id: 'cursor-auth',
    name: 'Cursor Auth',
    kind: 'provider',
    author: 'Alma Community',
    featured: true,
    recommendationTier: 'conditional',
    codeAgentStatus: ALMA_PLUGIN_COPY.featuredStatus.cursorAuth,
    riskNote: ALMA_PLUGIN_COPY.riskNote.cursorProxy,
  },
];

export function getAlmaFeaturedPlugins(
  registry: AlmaFeaturedPluginEntry[] = ALMA_FEATURED_PLUGIN_REGISTRY,
): AlmaFeaturedPluginEntry[] {
  return registry.filter((plugin) => plugin.featured);
}

function normalizeString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function normalizePluginKind(value: unknown): AlmaPluginKind | 'unsupported' {
  const raw = Array.isArray(value) ? value[0] : value;
  switch (normalizeString(raw)) {
    case 'ui':
      return 'ui';
    case 'theme':
      return 'theme';
    case 'provider':
      return 'provider';
    case 'command':
    case 'commands':
      return 'command';
    default:
      return 'unsupported';
  }
}

function normalizeAuthor(value: AlmaPluginRegistryItem['author']): string | undefined {
  if (typeof value === 'string') {
    return normalizeString(value);
  }
  return normalizeString(value?.name);
}

function normalizeCommands(values: unknown): string[] {
  if (!Array.isArray(values)) {
    return [];
  }

  return Array.from(new Set(values.map(normalizeString).filter((value): value is string => Boolean(value))));
}

function toFeaturedPluginEntry(plugin: AlmaPluginRegistryItem): AlmaFeaturedPluginEntry | null {
  const id = normalizeString(plugin.id) || normalizeString(plugin.name);
  const name = normalizeString(plugin.name) || id;
  const kind = normalizePluginKind(plugin.type);
  if (!id || !name || kind === 'unsupported') {
    return null;
  }

  return {
    id,
    name,
    kind,
    author: normalizeAuthor(plugin.author) || 'Unknown',
    featured: true,
    recommendationTier: kind === 'ui' ? 'default_visible' : 'conditional',
    codeAgentStatus: kind === 'command'
      ? ALMA_PLUGIN_COPY.normalizedStatus.command
      : `${kind}${ALMA_PLUGIN_COPY.normalizedStatus.managedSuffix}`,
    riskNote: kind === 'provider'
      ? ALMA_PLUGIN_COPY.riskNote.providerOAuth
      : kind === 'theme'
        ? ALMA_PLUGIN_COPY.riskNote.theme
        : kind === 'ui'
          ? ALMA_PLUGIN_COPY.riskNote.ui
          : ALMA_PLUGIN_COPY.riskNote.command,
  };
}

export function normalizeAlmaPluginRegistryFeatured(
  payload?: AlmaPluginRegistryPayload,
): AlmaFeaturedPluginEntry[] {
  const plugins = payload?.plugins;
  if (!Array.isArray(plugins)) {
    return ALMA_FEATURED_PLUGIN_REGISTRY;
  }

  return plugins
    .filter((plugin) => plugin.featured === true)
    .map(toFeaturedPluginEntry)
    .filter((plugin): plugin is AlmaFeaturedPluginEntry => Boolean(plugin));
}

export function getAlmaPluginSlashCommandCandidates(
  payload?: AlmaPluginRegistryPayload,
): AlmaPluginSlashCommandCandidate[] {
  const plugins = payload?.plugins;
  if (!Array.isArray(plugins)) {
    return [];
  }

  return plugins
    .filter((plugin) => plugin.featured === true && normalizePluginKind(plugin.type) === 'command')
    .map((plugin) => {
      const id = normalizeString(plugin.id) || normalizeString(plugin.name);
      const name = normalizeString(plugin.name) || id;
      const commands = normalizeCommands(plugin.commands);
      if (!id || !name || commands.length === 0) {
        return null;
      }
      return { id, name, commands };
    })
    .filter((plugin): plugin is AlmaPluginSlashCommandCandidate => Boolean(plugin));
}

export function adaptAlmaPluginToCodeAgentSpec(
  plugin: Pick<AlmaFeaturedPluginEntry, 'id' | 'name' | 'kind'>,
): AlmaPluginCodeAgentAdapterSpec {
  switch (plugin.kind) {
    case 'ui':
      return {
        id: plugin.id,
        name: plugin.name,
        kind: plugin.kind,
        surface: 'status_bar',
        installability: 'managed_ui_asset',
        canInstall: true,
        canExposeInSlash: false,
        requiredRuntimeCapabilities: ['marketplace-plugin-assets', 'ui-slot:status-bar', 'plugin-permissions:ui-readonly'],
        unsupportedReason: ALMA_PLUGIN_COPY.adapterUnsupportedReason.ui,
      };
    case 'theme':
      return {
        id: plugin.id,
        name: plugin.name,
        kind: plugin.kind,
        surface: 'theme',
        installability: 'managed_theme_asset',
        canInstall: true,
        canExposeInSlash: false,
        requiredRuntimeCapabilities: ['marketplace-plugin-assets', 'appearance:theme-api', 'theme:preview', 'theme:rollback'],
        unsupportedReason: ALMA_PLUGIN_COPY.adapterUnsupportedReason.theme,
      };
    case 'provider':
      return {
        id: plugin.id,
        name: plugin.name,
        kind: plugin.kind,
        surface: 'provider',
        installability: 'managed_provider_asset',
        canInstall: true,
        canExposeInSlash: false,
        requiredRuntimeCapabilities: ['marketplace-plugin-assets', 'provider-auth:oauth', 'secret-storage', 'quota-visibility', 'auth:revoke'],
        unsupportedReason: ALMA_PLUGIN_COPY.adapterUnsupportedReason.provider,
      };
    case 'command':
      return {
        id: plugin.id,
        name: plugin.name,
        kind: plugin.kind,
        surface: 'slash_command',
        installability: 'managed_command_asset',
        canInstall: true,
        canExposeInSlash: true,
        requiredRuntimeCapabilities: ['marketplace-plugin-assets', 'command-manifest', 'plugin-permissions:command'],
        unsupportedReason: ALMA_PLUGIN_COPY.adapterUnsupportedReason.command,
      };
    default:
      return {
        id: plugin.id,
        name: plugin.name,
        kind: plugin.kind,
        surface: 'slash_command',
        installability: 'reference_only',
        canInstall: false,
        canExposeInSlash: false,
        requiredRuntimeCapabilities: [],
        unsupportedReason: ALMA_PLUGIN_COPY.adapterUnsupportedReason.unsupported,
      };
  }
}

export function getAlmaPluginAdapterSpecs(
  plugins: AlmaFeaturedPluginEntry[] = ALMA_FEATURED_PLUGIN_REGISTRY,
): AlmaPluginCodeAgentAdapterSpec[] {
  return plugins.map(adaptAlmaPluginToCodeAgentSpec);
}
