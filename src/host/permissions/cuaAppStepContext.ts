// ============================================================================
// cua-driver 步骤行上的应用身份：只认 host 解析出来的那份。
//
// 运行中的步骤要说清「正在操作哪个应用」。授权卡已经用 resolveCuaAppTarget 在 host
// 侧解析应用身份（绝不采信模型自报），这里把同一份解析结果整理成步骤行可用的
// targetContext。解析链的三种降级结果不是用户能读的应用名，一律不上屏：
//   - pid / window_id 本身只用于反查，从不出现在名字里；
//   - 应用包名读不到时解析链会回落成裸 bundle id；
//   - launch_app 只带 name 时，那个 name 是模型给的拼写，不是驱动的观察。
// 既没有观察到的名字、也没有观察到的 bundle 时不给应用身份，步骤行用通用文案。
// ============================================================================

import type { ToolCallTargetContext } from '../../shared/contract';
import type { ComputerTargetApp } from './computerAppTarget';
import { parseCuaToolName } from './cuaAppTarget';

function cleanText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * A cua-driver step's app context, built only from what the host observed.
 * `label` is the name the driver reported or the bundle's localized name;
 * `iconHint` is the observed bundle identifier (icon lookup only, never shown).
 */
export function observedCuaAppContext(
  executionToolName: string,
  app: ComputerTargetApp,
): ToolCallTargetContext | undefined {
  const name = cleanText(app.name);
  const bundleId = cleanText(app.bundleId);
  const identifierFallback = Boolean(bundleId) && name?.toLowerCase() === bundleId?.toLowerCase();
  const modelNamedLaunch = !bundleId && parseCuaToolName(executionToolName) === 'launch_app';
  const label = name && !identifierFallback && !modelNamedLaunch ? name : undefined;
  if (!label && !bundleId) return undefined;
  return {
    kind: 'app',
    ...(label ? { label } : {}),
    ...(bundleId ? { iconHint: bundleId } : {}),
  };
}
