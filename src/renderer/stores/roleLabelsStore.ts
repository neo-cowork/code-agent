import { create } from 'zustand';
import { useAppStore } from './appStore';
import { languages } from '../i18n';
import type { RolePanelEntry } from '@shared/contract/roleAssets';
import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';

export type RoleLabels = Readonly<Record<string, string>>;

function buildRoleLabel(
  role: Pick<RolePanelEntry, 'roleId' | 'displayName' | 'profession'>,
  language: 'zh' | 'en',
): string {
  const localized = localizeBuiltinRole(
    role.roleId,
    { name: role.displayName?.trim() ?? '', profession: role.profession?.trim() },
    language,
  );
  const name = localized.name;
  const profession = localized.profession;
  return name && name !== role.roleId
    ? profession && profession !== name
      ? languages[language].roleEditReceipt.expertLabel.replace('{name}', () => name).replace('{profession}', () => profession)
      : name
    : role.roleId;
}

type RoleIdentity = Pick<RolePanelEntry, 'roleId' | 'displayName' | 'profession'> & Partial<Pick<RolePanelEntry, 'source'>>;

function buildRoleName(role: RoleIdentity, language: 'zh' | 'en'): string {
  if (role.source === 'orphan') return languages[language].sidebar.roster.orphan;
  const name = role.displayName?.trim() || role.roleId;
  if (role.source === 'user' || role.source === 'project') return name;
  // A visual save can arrive before listRoles. Use the same built-in lookup as resolveRoleLabel.
  return localizeBuiltinRole(role.roleId, { name }, language).name;
}

// Presentation only: IDs in commands and persisted messages stay unchanged.
export const useRoleLabelsStore = create<{
  roles: readonly RolePanelEntry[] | null;
  names: { zh: RoleLabels; en: RoleLabels };
  labels: { zh: RoleLabels; en: RoleLabels };
  setRoles: (roles: readonly RolePanelEntry[]) => void;
  setRoleLabel: (role: RoleIdentity) => void;
}>((set, get) => ({
  roles: null,
  names: { zh: {}, en: {} },
  labels: { zh: {}, en: {} },
  setRoles: (roles) => {
    const forLanguage = (language: 'zh' | 'en'): RoleLabels => Object.fromEntries(
      roles.map((role) => [role.roleId, buildRoleLabel(role, language)]),
    );
    const names = (language: 'zh' | 'en') => Object.fromEntries(
      roles.map((role) => [role.roleId, buildRoleName(role, language)]),
    );
    set({ roles, names: { zh: names('zh'), en: names('en') }, labels: { zh: forLanguage('zh'), en: forLanguage('en') } });
  },
  setRoleLabel: (role) => {
    const roles = get().roles;
    const current = roles?.find((entry) => entry.roleId === role.roleId);
    const updated = { ...current, ...role };
    set((state) => ({
      roles: roles?.map((entry) => entry === current ? { ...entry, ...role } : entry) ?? null,
      names: {
        zh: { ...state.names.zh, [role.roleId]: buildRoleName(updated, 'zh') },
        en: { ...state.names.en, [role.roleId]: buildRoleName(updated, 'en') },
      },
      labels: {
        zh: { ...state.labels.zh, [role.roleId]: buildRoleLabel(role, 'zh') },
        en: { ...state.labels.en, [role.roleId]: buildRoleLabel(role, 'en') },
      },
    }));
  },
}));

export function resolveRoleLabel(
  roleId: string,
  language: 'zh' | 'en',
  labels: RoleLabels = useRoleLabelsStore.getState().labels[language],
): string {
  const trimmed = roleId.trim();
  if (!trimmed) return '';
  if (Object.hasOwn(labels, trimmed) && labels[trimmed]) {
    return labels[trimmed];
  }
  return localizeBuiltinRole(trimmed, { name: trimmed }, language).name;
}

export function useRoleLabels(): RoleLabels {
  const language = useAppStore((state) => state.language);
  return useRoleLabelsStore((state) => state.labels[language]);
}

export function resolveRoleName(
  role: string | RolePanelEntry,
  language: 'zh' | 'en',
  names: RoleLabels = useRoleLabelsStore.getState().names[language],
): string {
  // A freshly listed entry is authoritative even if the shared cache has since changed.
  if (typeof role !== 'string') return buildRoleName(role, language);
  return Object.hasOwn(names, role) ? names[role] : resolveRoleLabel(role, language);
}

export function useRoleName(language: 'zh' | 'en') {
  const names = useRoleLabelsStore((state) => state.names[language]);
  return (roleId: string) => resolveRoleName(roleId, language, names);
}
