// ============================================================================
// Doctor Check - Provider Health（运行时健康监控状态）
// 复用 providerHealthMonitor 的滚动窗口数据，
// 把 healthy/degraded/recovering/unavailable 映射为 pass/warn/warn/fail。
// ============================================================================

import { DOCTOR_FIX_CODES } from '../../../shared/constants/doctor';
import { getProviderHealthMonitor } from '../../model/providerHealthMonitor';
import type { DoctorItem } from '../types';
import { doctorCopy } from '../i18n/doctorCopy';

export function checkProviderHealth(): DoctorItem[] {
  const { names, providerHealth: copy } = doctorCopy();
  const monitor = getProviderHealthMonitor();
  const healthMap = monitor.getHealthMap();
  const backendProcess = `backendPid=${process.pid}`;

  if (healthMap.size === 0) {
    return [
      {
        category: 'provider_health',
        name: names.providerHealthMonitor,
        status: 'skip',
        message: copy.noRuntimeData,
        rawDetails: backendProcess,
      },
    ];
  }

  const items: DoctorItem[] = [];
  for (const [provider, health] of healthMap) {
    let status: DoctorItem['status'];
    let suggestion: string | undefined;
    switch (health.status) {
      case 'healthy':
        status = 'pass';
        break;
      case 'degraded':
        status = 'warn';
        suggestion = copy.degradedSuggestion;
        break;
      case 'recovering':
        status = 'warn';
        suggestion = copy.recoveringSuggestion;
        break;
      case 'unavailable':
        status = 'fail';
        suggestion = copy.unavailableSuggestion;
        break;
      default:
        status = 'warn';
    }

    const errorRatePct = (health.errorRate * 100).toFixed(1);
    items.push({
      category: 'provider_health',
      name: provider,
      status,
      message: copy[health.status] ?? copy.unknown,
      details: [
        health.lastSuccessAt > 0 ? copy.replyTimes(health.latencyP50, health.latencyP95) : copy.noSuccessfulReplies,
        copy.failureCounts(errorRatePct, health.consecutiveErrors),
      ].join('\n'),
      rawDetails: `${health.status} · p50 ${health.latencyP50}ms · err ${errorRatePct}%\nconsecutiveErrors=${health.consecutiveErrors}, p95=${health.latencyP95}ms, ${backendProcess}`,
      includeDetailsInText: true,
      suggestion,
      fix: status === 'pass' ? undefined : { code: DOCTOR_FIX_CODES.OPEN_PROVIDER_SETTINGS },
    });
  }

  return items;
}
