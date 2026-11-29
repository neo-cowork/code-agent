// ============================================================================
// RuntimeAssetRow - 「本机功能」单个运行资产行（N-PY-RUNTIME-K2 rework r2）
//
// 从 UpdateSettings.tsx 抽出的展示组件：主行 = 名称 + 状态徽章 + 动作按钮，
// 全部 whitespace-nowrap + shrink-0（1440px 下不换行不竖排）；失败原因独占
// 主行下方一行，本地化文案为主、host 原始错误进 title 提示，logPath 存在时
// 提供「查看日志」动作。通用三件套（状态文案/显示名/tone）随行迁入，
// UpdateSettings.tsx 原样 re-export，测试导入面不变。
// ============================================================================

import React from 'react';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '../../../primitives';
import type { RuntimeAssetStatusEntry, RuntimeAssetsStatus } from '@shared/contract';
import { getRuntimeAssetDisplayKind } from '@shared/contract';
import type { PythonEnvAssetRowDisplay } from './pythonEnvAssetRow';
import { zh } from '../../../../i18n/zh';

type UpdateSettingsText = typeof zh.settings.update;
const DEFAULT_RUNTIME_ASSETS_TEXT = zh.settings.update.runtimeAssets;

type RuntimeCapabilityState = 'missing' | 'firstUseDownload' | 'available' | 'unsupported';

interface RuntimeCapabilityRow {
  id: string;
  displayName: string;
  state: RuntimeCapabilityState;
  statusText: string;
  tone: string;
  actionableAsset: RuntimeAssetStatusEntry | null;
  assets: RuntimeAssetStatusEntry[];
}

function classifyAssetState(asset: RuntimeAssetStatusEntry): RuntimeCapabilityState {
  if (asset.state === 'installed' || asset.state === 'bundledFallback') return 'available';
  if (asset.state === 'unsupported') return 'unsupported';
  if (asset.delivery === 'optional') return 'firstUseDownload';
  return 'missing';
}

function resolveGroupState(assets: RuntimeAssetStatusEntry[]): RuntimeCapabilityState {
  let worst: RuntimeCapabilityState = 'unsupported';
  for (const asset of assets) {
    const next = classifyAssetState(asset);
    if (next === 'missing') return 'missing';
    if (next === 'firstUseDownload') {
      worst = 'firstUseDownload';
    } else if (next === 'available' && worst === 'unsupported') {
      worst = 'available';
    }
  }
  return worst;
}

function formatCapabilityStatusText(
  state: RuntimeCapabilityState,
  text: UpdateSettingsText['runtimeAssets']['status'],
): string {
  if (state === 'available') return text.available;
  if (state === 'firstUseDownload') return text.firstUseDownload;
  if (state === 'unsupported') return text.unsupported;
  return text.missing;
}

function getCapabilityTone(state: RuntimeCapabilityState, assets: RuntimeAssetStatusEntry[]): string {
  if (state === 'available') {
    const hasBundledFallback = assets.some((asset) => asset.state === 'bundledFallback');
    return hasBundledFallback
      ? 'text-badge-warning bg-amber-500/10 border-badge-warning/30'
      : 'text-badge-success bg-green-500/10 border-badge-success/30';
  }
  return 'text-zinc-300 bg-zinc-700/40 border-zinc-600/60';
}

export function getRuntimeAssetDisplayName(
  asset: RuntimeAssetStatusEntry,
  text: UpdateSettingsText['runtimeAssets']['displayNames'] = DEFAULT_RUNTIME_ASSETS_TEXT.displayNames,
): string {
  const kind = getRuntimeAssetDisplayKind(asset);
  return kind ? text[kind] : asset.label;
}

/**
 * 将底层运行资产按用户可见能力名分组并裁决状态（缺失 > 首次使用时下载 > 已可用；全不适用才标不适用）。
 * 设置页摘要文案与每一行的徽章都只消费这份结果，避免同一能力一边报不可用一边标已可用。
 */
export function buildRuntimeCapabilityRows(
  status: RuntimeAssetsStatus | null,
  text: UpdateSettingsText['runtimeAssets'] = DEFAULT_RUNTIME_ASSETS_TEXT,
  isDeveloperMode = false,
): RuntimeCapabilityRow[] {
  if (!status) return [];
  const groups = new Map<string, RuntimeAssetStatusEntry[]>();
  for (const asset of status.assets) {
    const displayName = getRuntimeAssetDisplayName(asset, text.displayNames);
    const existing = groups.get(displayName);
    if (existing) {
      existing.push(asset);
    } else {
      groups.set(displayName, [asset]);
    }
  }

  const rows: RuntimeCapabilityRow[] = [];
  for (const [displayName, groupAssets] of groups) {
    const state = resolveGroupState(groupAssets);
    const hasOptional = groupAssets.some((asset) => asset.delivery === 'optional');
    if (!isDeveloperMode && !hasOptional && state !== 'missing') continue;
    const actionableAsset = groupAssets.find(
      (asset) => asset.delivery === 'optional' && asset.state === 'missing',
    ) ?? null;
    rows.push({
      id: groupAssets[0].id,
      displayName,
      state,
      statusText: formatCapabilityStatusText(state, text.status),
      tone: getCapabilityTone(state, groupAssets),
      actionableAsset,
      assets: groupAssets,
    });
  }
  return rows;
}

export function getRuntimeAssetStatusText(
  asset: RuntimeAssetStatusEntry,
  text: UpdateSettingsText['runtimeAssets']['status'] = DEFAULT_RUNTIME_ASSETS_TEXT.status,
): string {
  const [row] = buildRuntimeCapabilityRows(
    {
      runtimeBaseDir: '',
      activeManifestPath: '',
      assets: [asset],
      summary: { installed: 0, bundledFallback: 0, missing: 0, unsupported: 0 },
    },
    { ...DEFAULT_RUNTIME_ASSETS_TEXT, status: text },
    true,
  );
  return row.statusText;
}

interface RuntimeAssetRowProps {
  /** 来自 buildRuntimeCapabilityRows 的分组能力行；传入时直接作为唯一真源 */
  capability?: RuntimeCapabilityRow;
  /** 单资产直传入口（兼容独立行测试） */
  asset?: RuntimeAssetStatusEntry;
  /** python-env 行的安装中/失败态映射；非 python 资产传 null 走通用渲染 */
  pythonEnvRow: PythonEnvAssetRowDisplay | null;
  text: UpdateSettingsText['runtimeAssets'];
  /** 当前正在准备的资产 id（任一资产准备中时禁用所有准备按钮） */
  preparingAssetId: string | null;
  isPreparing: boolean;
  preparationPhase?: 'checking' | 'manifest' | 'downloading' | 'installing' | 'completed' | 'failed';
  preparationPercent?: number;
  /** 通用准备失败横幅已置位时按钮文案用「重试」 */
  forceRetryLabel: boolean;
  actionsDisabled: boolean;
  onPrepare: (assetId: string) => void;
  onOpenInstallLog: (logPath: string) => void;
}

export function RuntimeAssetRow({
  capability,
  asset,
  pythonEnvRow,
  text,
  preparingAssetId,
  isPreparing,
  preparationPhase,
  preparationPercent,
  forceRetryLabel,
  actionsDisabled,
  onPrepare,
  onOpenInstallLog,
}: RuntimeAssetRowProps) {
  const resolved = capability ?? (asset
    ? buildRuntimeCapabilityRows(
      {
        runtimeBaseDir: '',
        activeManifestPath: '',
        assets: [asset],
        summary: { installed: 0, bundledFallback: 0, missing: 0, unsupported: 0 },
      },
      text,
      true,
    )[0]
    : null);
  if (!resolved) return null;

  const actionableAsset = resolved.actionableAsset;
  return (
    <div data-testid={`runtime-asset-row-${resolved.id}`} className="flex flex-col items-end gap-1">
      <div className="flex items-center justify-end gap-2">
        <span className="text-xs text-zinc-400 whitespace-nowrap shrink-0">
          {resolved.displayName}
        </span>
        <span
          className={`text-xs px-2 py-1 rounded border whitespace-nowrap shrink-0 ${pythonEnvRow?.tone ?? resolved.tone}`}
        >
          {pythonEnvRow?.statusText ?? resolved.statusText}
        </span>
        {actionableAsset && pythonEnvRow?.action !== 'hide' && (
          <Button
            disabled={actionsDisabled || Boolean(preparingAssetId)}
            onClick={() => onPrepare(actionableAsset.id)}
            variant="ghost"
            size="sm"
            className="whitespace-nowrap shrink-0"
            leftIcon={isPreparing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
          >
            {isPreparing && preparationPhase === 'downloading' && preparationPercent !== undefined
              ? `${Math.round(preparationPercent)}%`
              : forceRetryLabel || pythonEnvRow?.action === 'retry' ? text.retryAsset : text.installAsset}
          </Button>
        )}
      </div>
      {pythonEnvRow?.failure && (
        <div className="flex items-center justify-end gap-2 max-w-[420px]">
          <span
            data-testid={`runtime-asset-failure-${resolved.id}`}
            className="text-xs text-right leading-relaxed text-badge-warning"
            title={pythonEnvRow.failure.detail}
          >
            {pythonEnvRow.failure.reasonText}
          </span>
          {pythonEnvRow.failure.logPath && (
            <Button
              data-testid={`runtime-asset-open-log-${resolved.id}`}
              variant="ghost"
              size="sm"
              className="whitespace-nowrap shrink-0"
              onClick={() => onOpenInstallLog(pythonEnvRow.failure?.logPath ?? '')}
            >
              {text.openInstallLog}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
