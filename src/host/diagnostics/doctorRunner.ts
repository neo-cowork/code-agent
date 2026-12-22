// ============================================================================
// Doctor Runner - 聚合层
// 把所有 check 串/并联起来，对每个 category 加超时保护，
// 输出统一的 DoctorReport。
// ============================================================================

import {
  checkConfigDir,
  checkDatabase,
  checkDiskUsage,
  checkNodeVersion,
} from './checks/environment';
import { checkProviderConnectivity } from './checks/network';
import { checkProviderHealth } from './checks/providerHealth';
import { checkQuickModelAuth } from './checks/quickModelAuth';
import { checkCurrentBrowserRelay } from './checks/browserRelay';
import { checkMcpServers } from './checks/mcp';
import { checkHooksConfig } from './checks/hooks';
import { checkAppVersion } from './checks/version';
import { checkOsSandbox } from './checks/sandbox';
import { DOCTOR_FIX_CODES, DOCTOR_TIMEOUTS } from '../../shared/constants/doctor';
import { OS_SANDBOX_DOCTOR_ITEM_NAME } from '../../shared/constants/sandbox';
import type {
  DoctorCategory,
  DoctorItem,
  DoctorReport,
  RunDoctorOptions,
} from './types';
import { doctorCopy } from './i18n/doctorCopy';

/** 包一层 Promise.race 加超时，超时时返回兜底 warn 项 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: () => T,
): Promise<{ value: T; timedOut: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<{ value: T; timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ value: fallback(), timedOut: true }), timeoutMs);
  });
  try {
    const value = await Promise.race([
      promise.then((v) => ({ value: v, timedOut: false as const })),
      timeoutPromise,
    ]);
    return value;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 单项超时兜底项 */
function timeoutItem(
  category: DoctorCategory,
  name: string,
  timeoutMs: number,
  scope: 'check' | 'overall' = 'check',
): DoctorItem {
  return {
    category,
    name,
    status: 'warn',
    message: scope === 'overall'
      ? doctorCopy().runner.overallTimeout((timeoutMs / 1000).toFixed(0))
      : doctorCopy().runner.checkTimeout((timeoutMs / 1000).toFixed(0)),
    suggestion: doctorCopy().runner.timeoutSuggestion,
    fix: { code: fixCodeForCategory(category) },
  };
}

function fixCodeForCategory(category: DoctorCategory): NonNullable<DoctorItem['fix']>['code'] {
  switch (category) {
    case 'environment':
      return DOCTOR_FIX_CODES.OPEN_RUNTIME_HELP;
    case 'database':
    case 'config':
    case 'disk':
      return DOCTOR_FIX_CODES.OPEN_DATA_DIRECTORY;
    case 'network':
    case 'version':
      return DOCTOR_FIX_CODES.OPEN_PROXY_HELP;
    case 'provider_health':
      return DOCTOR_FIX_CODES.OPEN_PROVIDER_SETTINGS;
    case 'mcp':
      return DOCTOR_FIX_CODES.OPEN_MCP_SETTINGS;
    case 'hooks':
      return DOCTOR_FIX_CODES.OPEN_HOOKS_SETTINGS;
  }
}

interface CheckJob {
  category: DoctorCategory;
  name: string;
  /** 是否依赖网络（受 skipNetwork 控制） */
  network?: boolean;
  run: () => Promise<DoctorItem[]>;
}

export async function runDoctor(opts?: RunDoctorOptions): Promise<DoctorReport> {
  const startedAt = Date.now();
  const perCheckTimeoutMs = opts?.perCheckTimeoutMs ?? DOCTOR_TIMEOUTS.DEFAULT_PER_CHECK_MS;
  const overallTimeoutMs = opts?.overallTimeoutMs ?? DOCTOR_TIMEOUTS.DEFAULT_OVERALL_MS;
  const deadline = startedAt + overallTimeoutMs;
  const skipNetwork = !!opts?.skipNetwork;

  // 顺序与 DOCTOR_CATEGORIES 保持一致 — 影响 CLI 输出顺序
  const { names, mcp } = doctorCopy();
  const jobs: CheckJob[] = [
    {
      category: 'environment',
      name: names.nodeVersion,
      run: async () => [checkNodeVersion()],
    },
    {
      category: 'environment',
      name: OS_SANDBOX_DOCTOR_ITEM_NAME,
      run: async () => [checkOsSandbox()],
    },
    {
      category: 'database',
      name: names.database,
      run: async () => [await checkDatabase()],
    },
    {
      category: 'config',
      name: names.configDir,
      run: async () => [checkConfigDir()],
    },
    {
      category: 'disk',
      name: names.diskUsage,
      run: async () => [await checkDiskUsage()],
    },
    {
      category: 'network',
      name: names.providerConnectivity,
      network: true,
      run: checkProviderConnectivity,
    },
    {
      category: 'provider_health',
      name: names.providerHealth,
      run: async () => checkProviderHealth(),
    },
    {
      category: 'provider_health',
      name: names.quickModelAuth,
      run: async () => checkQuickModelAuth(),
    },
    {
      category: 'provider_health',
      name: names.browserRelay,
      run: checkCurrentBrowserRelay,
    },
    {
      category: 'mcp',
      name: mcp.listName,
      run: async () => checkMcpServers(),
    },
    {
      category: 'hooks',
      name: names.hooksConfig,
      run: async () => checkHooksConfig(process.cwd()),
    },
    {
      category: 'version',
      name: names.appVersion,
      network: true,
      run: async () => [await checkAppVersion()],
    },
  ];

  const selectedJobs = opts?.category
    ? jobs.filter((job) => job.category === opts.category)
    : jobs;
  const items: DoctorItem[] = [];
  let overallTimedOut = false;

  for (const job of selectedJobs) {
    const jobStart = Date.now();
    const remainingOverallMs = deadline - jobStart;

    if (overallTimedOut || remainingOverallMs <= 0) {
      items.push({
        ...timeoutItem(job.category, job.name, overallTimeoutMs, 'overall'),
        durationMs: 0,
      });
      continue;
    }

    if (job.network && skipNetwork) {
      items.push({
        category: job.category,
        name: job.name,
        status: 'skip',
        message: doctorCopy().runner.skippedNetwork,
      });
      continue;
    }

    try {
      const effectiveTimeoutMs = Math.min(perCheckTimeoutMs, remainingOverallMs);
      const limitedByOverallTimeout = remainingOverallMs <= perCheckTimeoutMs;
      const { value, timedOut } = await withTimeout(
        job.run(),
        effectiveTimeoutMs,
        () => [
          timeoutItem(
            job.category,
            job.name,
            limitedByOverallTimeout ? overallTimeoutMs : perCheckTimeoutMs,
            limitedByOverallTimeout ? 'overall' : 'check',
          ),
        ],
      );
      overallTimedOut = timedOut && limitedByOverallTimeout;

      const durationMs = Date.now() - jobStart;
      const checkItems = value.map((item) => ({
        ...item,
        durationMs: item.durationMs ?? durationMs,
      }));

      items.push(...checkItems);
    } catch (err) {
      items.push({
        category: job.category,
        name: job.name,
        status: 'fail',
        message: doctorCopy().runner.checkThrew,
        details: err instanceof Error ? err.message : String(err),
        suggestion: doctorCopy().runner.checkThrewSuggestion,
        durationMs: Date.now() - jobStart,
        fix: { code: fixCodeForCategory(job.category) },
      });
    }
  }

  const summary = {
    pass: items.filter((i) => i.status === 'pass').length,
    warn: items.filter((i) => i.status === 'warn').length,
    fail: items.filter((i) => i.status === 'fail').length,
    skip: items.filter((i) => i.status === 'skip').length,
  };

  return {
    timestamp: startedAt,
    durationMs: Date.now() - startedAt,
    items,
    summary,
  };
}
