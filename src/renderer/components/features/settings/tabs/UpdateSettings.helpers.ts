// ============================================================================
// UpdateSettings.helpers - 渲染层热更新诊断行纯函数
// 从 UpdateSettings.tsx 纯平移拆出（god-file 债务门 1009/1000）。
// ============================================================================

import type { DesktopShellDiagnostics, DesktopShellResourceCheck, NativePermissionSnapshot, RendererBundleStatus } from '@shared/contract';
import { zh } from '../../../../i18n/zh';
import { interpolate } from '../../../../i18n/interpolate';
import { getRuntimeAssetDisplayName } from './RuntimeAssetRow';

type UpdateSettingsText = typeof zh.settings.update;
const DEFAULT_UPDATE_SETTINGS_TEXT = zh.settings.update;

export interface DesktopShellDiagnosticRow {
  key?: string;
  label: string;
  value: string;
  copyValue?: string;
}

function shortContentHash(contentHash: string | undefined): string {
  return contentHash ? contentHash.slice(0, 12) : 'unknown';
}

export function getRendererBundleDiagnosticRows(
  status: RendererBundleStatus | null,
  text: UpdateSettingsText['rendererBundle'] = DEFAULT_UPDATE_SETTINGS_TEXT.rendererBundle,
): Array<{ label: string; value: string }> {
  if (!status) return [];
  const labels = text.diagnosticLabels;
  const rows: Array<{ label: string; value: string }> = [];
  rows.push({
    label: labels.current,
    value: status.activeBundle
      ? `v${status.activeBundle.version} · ${shortContentHash(status.activeBundle.contentHash)}`
      : labels.builtinVersion,
  });
  if (status.disabledReason) {
    rows.push({ label: labels.disabledReason, value: status.disabledReason });
  }
  if (status.source) {
    rows.push({
      label: labels.sourceEntry,
      value: [
        status.source.manifestUrlOverride ? 'manifest override' : 'channel',
        status.source.channel,
      ].filter(Boolean).join(' · '),
    });
    if (status.source.errorReason) {
      rows.push({
        label: labels.sourceError,
        value: [
          status.source.errorReason,
          status.source.errorTarget,
        ].filter(Boolean).join(' · '),
      });
    } else if (status.source.manifestUrl) {
      rows.push({ label: labels.manifestConfig, value: status.source.manifestUrl });
    }
    if (status.source.rolloutPolicyUrl) {
      rows.push({ label: labels.policyEntry, value: status.source.rolloutPolicyUrl });
    }
    if (status.source.cohort) {
      rows.push({ label: labels.cohort, value: status.source.cohort });
    }
  }
  const attempt = status.lastAttempt;
  if (!attempt) return rows;
  rows.push({
    label: labels.recentCheck,
    value: [
      attempt.outcome,
      attempt.reason,
      attempt.checkedAt,
    ].filter(Boolean).join(' · '),
  });
  if (attempt.manifest) {
    rows.push({
      label: labels.candidateVersion,
      value: [
        `v${attempt.manifest.version}`,
        `min shell v${attempt.manifest.minShellVersion}`,
        `${attempt.manifest.requiredShellCapabilitiesCount} capabilities`,
        attempt.manifest.requiredRuntimeAssetsCount
          ? `${attempt.manifest.requiredRuntimeAssetsCount} runtime assets`
          : null,
        attempt.manifest.requiredResourcesCount
          ? `${attempt.manifest.requiredResourcesCount} resources`
          : null,
        attempt.manifest.rollbackToBuiltin ? 'rollback' : null,
      ].filter(Boolean).join(' · '),
    });
    if (attempt.manifest.contentHash) {
      rows.push({
        label: labels.candidateHash,
        value: shortContentHash(attempt.manifest.contentHash),
      });
    }
  }
  if (attempt.manifestUrl) {
    rows.push({ label: labels.manifest, value: attempt.manifestUrl });
  }
  if (attempt.rollout) {
    rows.push({
      label: labels.policyDecision,
      value: [
        attempt.rollout.decision,
        attempt.rollout.policyVersion,
        attempt.rollout.rolloutApplied === true ? 'target' : null,
        attempt.rollout.rolloutApplied === false ? 'fallback' : null,
        attempt.rollout.fallbackReason,
        attempt.rollout.reason,
      ].filter(Boolean).join(' · '),
    });
  }
  if (attempt.runtimeAssetPreparation) {
    rows.push({
      label: labels.runtimePrepare,
      value: [
        `${attempt.runtimeAssetPreparation.installed.length} installed`,
        `${attempt.runtimeAssetPreparation.skipped.length} skipped`,
        attempt.runtimeAssetPreparation.errorMessage,
      ].filter(Boolean).join(' · '),
    });
  }
  return rows;
}

function getDesktopShellResourceStatusText(
  status: DesktopShellResourceCheck['status'],
  labels: UpdateSettingsText['desktopShell']['diagnosticLabels'],
): string {
  if (status === 'present') return labels.resourcePresent;
  if (status === 'missing') return labels.resourceMissing;
  if (status === 'not-executable') return labels.resourceNotExecutable;
  return labels.resourceUnknown;
}

function getDesktopShellResourceDiagnosticRows(
  resources: DesktopShellResourceCheck[],
  labels: UpdateSettingsText['desktopShell']['diagnosticLabels'],
): DesktopShellDiagnosticRow[] {
  const orderedResources = [
    ...resources.filter((resource) => resource.status !== 'present'),
    ...resources.filter((resource) => resource.status === 'present'),
  ];
  return orderedResources.map((resource) => ({
    key: `resource:${resource.id}`,
    label: `${resource.label} (${resource.id})`,
    value: [
      getDesktopShellResourceStatusText(resource.status, labels),
      resource.required ? null : labels.resourceOptional,
      resource.path,
    ].filter(Boolean).join(' · '),
    copyValue: resource.path,
  }));
}


function getNativePermissionSummaryText(snapshot: NativePermissionSnapshot | null | undefined): string | null {
  if (!snapshot) return null;
  const parts = [
    `${snapshot.summary.granted} granted`,
    snapshot.summary.denied ? `${snapshot.summary.denied} denied` : null,
    snapshot.summary.needsRestart ? `${snapshot.summary.needsRestart} needs_restart` : null,
    snapshot.summary.wrongBundleId ? `${snapshot.summary.wrongBundleId} wrong_bundle_id` : null,
    snapshot.summary.unknown ? `${snapshot.summary.unknown} unknown` : null,
    snapshot.summary.unsupported ? `${snapshot.summary.unsupported} unsupported` : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

export function getDesktopShellDiagnosticRows(
  diagnostics: DesktopShellDiagnostics | null,
  text: UpdateSettingsText = DEFAULT_UPDATE_SETTINGS_TEXT,
): DesktopShellDiagnosticRow[] {
  if (!diagnostics) return [];
  const labels = text.desktopShell.diagnosticLabels;
  const missingResources = diagnostics.resources.filter((resource) => resource.status !== 'present');
  const rows: Array<{ label: string; value: string }> = [
    { label: labels.bootStage, value: diagnostics.boot.stage },
    {
      label: 'webServer',
      value: [
        diagnostics.webServer.health,
        `pid ${diagnostics.webServer.pid ?? diagnostics.boot.webServerPid ?? 'unknown'}`,
        `port ${diagnostics.app.webPort}`,
      ].join(' · '),
    },
    {
      label: 'boot token',
      value: diagnostics.boot.healthMatchedBootToken === true
        ? 'matched'
        : diagnostics.boot.healthMatchedBootToken === false
          ? 'mismatch'
          : 'unknown',
    },
  ];
  if (diagnostics.channelIsolation) {
    rows.push({
      label: labels.channelIsolation,
      value: [
        diagnostics.channelIsolation.channel,
        diagnostics.channelIsolation.status,
        `port ${diagnostics.channelIsolation.webPort}/${diagnostics.channelIsolation.expectedWebPort}`,
        diagnostics.channelIsolation.bundleId ?? 'bundle unknown',
      ].join(' · '),
    });
    for (const check of diagnostics.channelIsolation.checks) {
      rows.push({
        label: `channel:${check.label}`,
        value: `${check.status} · ${check.detail}`,
      });
    }
  }
  if (diagnostics.renderer) {
    rows.push({
      label: 'renderer',
      value: `${diagnostics.renderer.source} · ${diagnostics.renderer.reason}`,
    });
    if (diagnostics.renderer.activeBundle) {
      rows.push({
        label: 'active bundle',
        value: `v${diagnostics.renderer.activeBundle.version} · ${shortContentHash(diagnostics.renderer.activeBundle.contentHash)}`,
      });
    }
  }
  rows.push({
    label: labels.resourceCheck,
    value: missingResources.length
      ? `${interpolate(labels.resourceMissingCount, { count: missingResources.length })} · ${missingResources.map((resource) => resource.id).join(', ')}`
      : interpolate(labels.resourcePresentCount, { count: diagnostics.resources.length }),
  });
  rows.push(...getDesktopShellResourceDiagnosticRows(diagnostics.resources, labels));
  if (diagnostics.runtimeAssets) {
    rows.push({
      label: labels.runtimeAssets,
      value: [
        interpolate(labels.runtimeInstalledCount, { count: diagnostics.runtimeAssets.summary.installed }),
        interpolate(labels.runtimeBundledCount, { count: diagnostics.runtimeAssets.summary.bundledFallback }),
        interpolate(labels.runtimeMissingCount, { count: diagnostics.runtimeAssets.summary.missing }),
      ].join(' · '),
    });
    rows.push({
      label: labels.runtimeLedger,
      value: [
        `${diagnostics.runtimeAssets.assets.length} registered`,
        `${diagnostics.runtimeAssets.assets.filter((asset) => asset.registry?.hash).length} hashed`,
        `${diagnostics.runtimeAssets.assets.filter((asset) => asset.registry?.minShellVersion).length} min-shell`,
      ].join(' · '),
    });
    for (const asset of diagnostics.runtimeAssets.assets) {
      const registry = asset.registry;
      if (!registry) continue;
      rows.push({
        label: `asset:${getRuntimeAssetDisplayName(asset, text.runtimeAssets.displayNames)}`,
        value: [
          registry.state,
          registry.source,
          registry.platform,
          registry.version ? `v${registry.version}` : null,
          registry.minShellVersion ? `min ${registry.minShellVersion}` : null,
          registry.hash ? `${registry.hashKind ?? 'hash'}:${shortContentHash(registry.hash)}` : null,
        ].filter(Boolean).join(' · '),
      });
    }
  }
  const permissionSummary = getNativePermissionSummaryText(diagnostics.nativePermissions);
  if (permissionSummary) {
    rows.push({ label: labels.systemPermissions, value: permissionSummary });
    for (const permission of diagnostics.nativePermissions?.permissions ?? []) {
      rows.push({
        label: permission.label,
        value: [
          permission.status,
          permission.required ? 'required' : 'optional',
          permission.action,
          permission.bundleId ? `bundle ${permission.bundleId}` : null,
        ].filter(Boolean).join(' · '),
      });
    }
  }
  if (diagnostics.boot.diagnosticFile) {
    rows.push({ label: labels.diagnosticFile, value: diagnostics.boot.diagnosticFile });
  }
  if (diagnostics.issues.length > 0) {
    rows.push({
      label: labels.knownIssues,
      value: diagnostics.issues.map((issue) => `${issue.severity}:${issue.code}`).join(' · '),
    });
  }
  if (diagnostics.boot.previousFailure) {
    rows.push({
      label: labels.previousFailure,
      value: [
        diagnostics.boot.previousFailure.stage,
        diagnostics.boot.previousFailure.code,
        diagnostics.boot.previousFailure.generatedAt,
      ].filter(Boolean).join(' · '),
    });
  }
  if (diagnostics.repairActions?.length) {
    rows.push({
      label: labels.repairActions,
      value: diagnostics.repairActions.map((action) => (
        Object.hasOwn(text.desktopShell.repairActionLabels, action.kind)
          ? text.desktopShell.repairActionLabels[action.kind]
          : action.label
      )).join(' · '),
    });
  }
  return rows;
}
