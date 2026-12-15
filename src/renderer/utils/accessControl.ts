// ============================================================================
// Renderer Access Control
// Small UI-facing registry for admin-only surfaces.
// ============================================================================

import { ACCESS_CONTROL_LABELS } from '../i18n/rendererUtilsCopy';

export interface AccessSubject {
  isAdmin?: boolean | null;
}

export const ACCESS_CONTROL_REGISTRY = {
  // 旧 settings.users/invites/controlPlane/capabilities 注册项已随管理面重构移除（2026-07 方案 9C）；
  // 当前管理功能在 app 内 Settings > Admin 组（admin-only）。
  // 插件入口仅管理员可见；Hook 仍允许普通用户自行配置。
  'settings.plugins': {
    label: ACCESS_CONTROL_LABELS.zh['settings.plugins'],
    adminOnly: true,
  },
  'settings.hooks': {
    label: ACCESS_CONTROL_LABELS.zh['settings.hooks'],
    adminOnly: false,
  },
  'prompt.manager': {
    label: ACCESS_CONTROL_LABELS.zh['prompt.manager'],
    adminOnly: true,
  },
  'capability.internal': {
    label: ACCESS_CONTROL_LABELS.zh['capability.internal'],
    adminOnly: true,
  },
  'telemetry.replay': {
    label: ACCESS_CONTROL_LABELS.zh['telemetry.replay'],
    adminOnly: true,
  },
} as const;

export type AccessControlledFeature = keyof typeof ACCESS_CONTROL_REGISTRY;

export function createAccessSubject(subject?: AccessSubject | null): AccessSubject {
  return {
    isAdmin: subject?.isAdmin === true,
  };
}

export function canAccessFeature(
  feature: AccessControlledFeature,
  subject?: AccessSubject | null,
): boolean {
  const rule = ACCESS_CONTROL_REGISTRY[feature];
  if (!rule.adminOnly) return true;
  return subject?.isAdmin === true;
}

export function canAccessAnyFeature(
  features: readonly AccessControlledFeature[],
  subject?: AccessSubject | null,
): boolean {
  return features.some((feature) => canAccessFeature(feature, subject));
}
