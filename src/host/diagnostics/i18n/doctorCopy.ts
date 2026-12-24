// ============================================================================
// 诊断（Doctor）报告里给人看的文字：检查项名称、结论、建议。
// 报告在宿主侧生成，所以文案也在宿主侧按界面语言选（readUiLanguage，读不到按中文）——
// 做法同 tools/modules/design/generationCostConfirm.ts（FB-1285）。
// 各检查只拿 doctorCopy() 的结果拼报告，自己不写任何语言的字面量（FB-1291）。
// ============================================================================
import type { QuickModelFailureReason } from '../../model/quickModel';
import { readUiLanguage } from '../../session/sessionTitleHostPrompt';

type CallFailure = Exclude<QuickModelFailureReason, 'invalid_response'>;

const zhCallFailures: Record<CallFailure, string> = {
  not_configured: '未配置快模型',
  limiter_unavailable: '请求限流服务不可用',
  rate_limited: '请求过于频繁',
  server_error: '服务器出错',
  http_error: 'HTTP 请求失败',
  auth_failed: '鉴权失败',
  empty_response: '响应为空',
  truncated_response: '响应不完整',
  transport_error: '网络传输失败',
};

const enCallFailures: Record<CallFailure, string> = {
  not_configured: 'no fast model is configured',
  limiter_unavailable: 'the rate limiter is unavailable',
  rate_limited: 'too many requests',
  server_error: 'the server returned an error',
  http_error: 'the HTTP request failed',
  auth_failed: 'sign-in failed',
  empty_response: 'the response was empty',
  truncated_response: 'the response was cut short',
  transport_error: 'the connection failed',
};

interface DoctorCopy {
  runner: {
    overallTimeout: (seconds: string) => string;
    checkTimeout: (seconds: string) => string;
    timeoutSuggestion: string;
    skippedNetwork: string;
    checkThrew: string;
    checkThrewSuggestion: string;
  };
  names: {
    nodeVersion: string;
    configDir: string;
    database: string;
    diskUsage: string;
    configDirSize: string;
    browserRelay: string;
    providerConnectivity: string;
    providerHealth: string;
    quickModelAuth: string;
    quickModelHealth: string;
    hooksConfig: string;
    hooksConfigOf: (source: string) => string;
    appVersion: string;
    providerHealthMonitor: string;
  };
  network: {
    noApiKey: string;
    connectFailed: string;
    summary: (code: string, message: string) => string;
    suggestion: (code: string, suggestion: string) => string;
    internalError: (message: string) => string;
    checkException: string;
  };
  providerHealth: {
    healthy: string;
    degraded: string;
    recovering: string;
    unavailable: string;
    unknown: string;
    noRuntimeData: string;
    degradedSuggestion: string;
    recoveringSuggestion: string;
    unavailableSuggestion: string;
  };
  version: {
    updateServiceMissing: string;
    updateAvailable: (current: string, latest: string) => string;
    updateSuggestion: string;
    upToDate: (current: string) => string;
    checkFailed: (message: string) => string;
    checkFailedSuggestion: (current: string) => string;
  };
  mcp: {
    listName: string;
    toolCount: (n: number) => string;
    resourceCount: (n: number) => string;
    connected: string;
    lazy: string;
    connecting: string;
    connectingSuggestion: string;
    disconnected: string;
    disconnectedSuggestion: string;
    error: string;
    errorSuggestion: string;
    noServers: string;
  };
  hooks: {
    notConfigured: string;
    jsonParseFailed: string;
    jsonParseSuggestion: string;
    loaded: (count: number) => string;
    noHooks: string;
    parseError: string;
    parseErrorSuggestion: string;
  };
  quickModel: {
    authFailed: (provider: string, model: string, status: number | string) => string;
    authFailedSuggestion: string;
    noRecentFailure: string;
    modelLabel: (provider: string, model: string) => string;
    statusLabel: (status: number | string) => string;
    invalidResponse: string;
    callFailed: (reason: CallFailure) => string;
    degraded: (modelLabel: string, reasonLabel: string, statusLabel: string) => string;
    degradedSuggestion: string;
  };
  browserRelay: {
    connected: string;
    error: string;
    listening: string;
    stopped: string;
    unsupported: string;
    reinstall: string;
    reload: string;
    pair: string;
    restore: string;
    start: string;
    switchBrowser: string;
  };
  environment: {
    folderFound: string;
    folderMissing: string;
    databaseMissing: string;
    databaseUnchecked: string;
    normal: string;
    needsRepair: string;
    readOnly: string;
    readOnlySuggestion: string;
    restoreSuggestion: string;
    databaseUnreadable: string;
    checked: string;
    diskUnavailable: string;
    upgradeNode: string;
    configDirAutoCreated: string;
    databaseAutoCreated: string;
    databaseNotReady: string;
    restartForMigration: string;
    checkDatabasePermissions: string;
    checkConfigDirAccess: string;
  };
}

const DOCTOR_COPY: Record<'zh' | 'en', DoctorCopy> = {
  zh: {
    runner: {
      overallTimeout: (seconds) => `整体检查超时（${seconds}s）`,
      checkTimeout: (seconds) => `检查超时（${seconds}s）`,
      timeoutSuggestion: '可能是网络或外部进程响应慢；可重试',
      skippedNetwork: '本次未检查网络',
      checkThrew: '检查抛错',
      checkThrewSuggestion: '查看详情排查；若无法恢复，请反馈问题',
    },
    names: {
      nodeVersion: 'Node.js 版本',
      configDir: '数据文件夹',
      database: 'SQLite 数据库',
      diskUsage: '磁盘使用情况',
      configDirSize: '数据文件夹大小',
      browserRelay: '浏览器连接',
      providerConnectivity: '模型服务连接',
      providerHealth: '模型服务状态',
      quickModelAuth: '快模型鉴权',
      quickModelHealth: '快模型健康',
      hooksConfig: '自动规则配置',
      hooksConfigOf: (source) =>
        `${source === 'global' ? '全局' : source === 'project' ? '项目' : source}自动规则配置`,
      appVersion: '应用版本',
      providerHealthMonitor: 'Provider 健康监控',
    },
    network: {
      noApiKey: '未配置 API Key',
      connectFailed: '连接失败',
      // 这些连接测试消息内含响应正文、服务标识或异常原文，诊断页将原文留在详情。
      summary: (code, message) => {
        switch (code) {
          case 'API_ERROR': return '接口请求失败';
          case 'UNSUPPORTED_PROVIDER': return '该模型服务不支持连接测试';
          case 'NETWORK_ERROR': return '网络连接出错';
          case 'UNKNOWN_ERROR': return '连接失败';
          default: return message;
        }
      },
      suggestion: (code, suggestion) => {
        switch (code) {
          case 'API_ERROR': return '请检查接口地址和密钥配置';
          case 'NETWORK_ERROR': return '请检查网络连接和代理设置，或确认接口地址正确';
          case 'TIMEOUT': return '请检查网络连接，访问海外服务可能需要代理';
          default: return suggestion;
        }
      },
      internalError: () => '内部错误',
      checkException: '检查异常',
    },
    providerHealth: {
      healthy: '正常',
      degraded: '服务不稳定',
      recovering: '正在恢复',
      unavailable: '不可用',
      unknown: '状态未知',
      noRuntimeData: '当前后端进程尚无运行时数据（启动/重启后未发起过 API 请求）',
      degradedSuggestion: '错误率偏高，可观察是否需要切换 provider',
      recoveringSuggestion: '正在恢复中，连续成功 3 次后恢复正常',
      unavailableSuggestion: '错误率超过 70%，建议临时切换到其他 provider',
    },
    version: {
      updateServiceMissing: '更新服务未初始化（命令行模式）',
      updateAvailable: (current, latest) => `有新版可更新：${current} → ${latest}`,
      updateSuggestion: '在设置面板点"检查更新"或直接下载新版',
      upToDate: (current) => `已是最新版本 v${current}`,
      checkFailed: () => '更新检查失败',
      checkFailedSuggestion: (current) => `可能是网络问题，可忽略；当前版本 v${current}`,
    },
    mcp: {
      listName: 'MCP 服务器',
      toolCount: (n) => `${n} 工具`,
      resourceCount: (n) => `${n} 资源`,
      connected: '已连接',
      lazy: '懒加载（尚未触发首次调用）',
      connecting: '连接中',
      connectingSuggestion: '如果长时间停在此状态，检查服务器是否真的在启动',
      disconnected: '未连接',
      disconnectedSuggestion: '若希望立即可用，可在 MCP 面板手动连接',
      error: '连接错误',
      errorSuggestion: '检查服务器命令、网络、依赖；详细错误见详情',
      noServers: '尚未配置任何 MCP 服务器',
    },
    hooks: {
      notConfigured: '未配置（不存在）',
      jsonParseFailed: 'JSON 解析失败',
      jsonParseSuggestion: '检查 JSON 语法（引号、逗号、括号匹配）',
      loaded: (count) => `${count} 条自动规则已加载`,
      noHooks: '文件可解析但没有自动规则',
      parseError: '解析出错',
      parseErrorSuggestion: '查看上方详情中的解析错误',
    },
    quickModel: {
      authFailed: (provider, model, status) =>
        `快模型（${provider} / ${model}）鉴权失败（HTTP ${status}），API Key 可能已失效或过期`,
      authFailedSuggestion: '请前往模型设置更新对应 Provider 的 API Key',
      noRecentFailure: '最近未检测到快模型失败',
      modelLabel: (provider, model) => `（${provider} / ${model}）`,
      statusLabel: (status) => `，HTTP ${status}`,
      invalidResponse: '响应格式异常',
      callFailed: (reason) => `调用失败：${zhCallFailures[reason]}`,
      degraded: (modelLabel, reasonLabel, statusLabel) =>
        `快模型${modelLabel}${reasonLabel}${statusLabel}，记忆判定或写回可能已降级`,
      degradedSuggestion: '请检查模型 Provider 的接口地址、模型兼容性与服务状态后重试',
    },
    browserRelay: {
      connected: '已连接',
      error: '连接出错',
      listening: '正在等待浏览器扩展连接',
      stopped: '已停止',
      unsupported: '当前版本不支持浏览器连接',
      reinstall: '找不到已连接的扩展。下次运行前，请重新安装或加载随应用提供的扩展。',
      reload: '请重新加载随当前版本提供的扩展，再运行诊断。协议或功能不匹配时无法继续。',
      pair: '请打开浏览器，重新加载随应用提供的扩展，等待自动配对。',
      restore: '请先恢复随应用提供的浏览器扩展，再启用浏览器连接任务。',
      start: '请在浏览器面板中启动浏览器连接，等扩展连接后再运行诊断。',
      switchBrowser: '请使用支持浏览器连接的版本，或选择隔离的托管浏览器。',
    },
    environment: {
      folderFound: '已找到',
      folderMissing: '未找到数据文件夹',
      databaseMissing: '未找到数据库',
      databaseUnchecked: '暂时无法检查',
      normal: '正常',
      needsRepair: '需要修复',
      readOnly: '只读',
      readOnlySuggestion: '数据库处于只读状态。仍可查看和搜索历史记录，暂时无法新建会话、写入记忆或运行任务。损坏的文件会被隔离并保留。',
      restoreSuggestion: '下次启动时会尝试从备份恢复数据库。损坏的文件会被隔离并保留。',
      databaseUnreadable: '无法读取数据库',
      checked: '已检查',
      diskUnavailable: '无法检查磁盘使用情况',
      upgradeNode: '请升级 Node.js 到 18 或以上版本',
      configDirAutoCreated: '应用首次启动会自动创建配置目录，可忽略此警告',
      databaseAutoCreated: '应用首次运行时会自动创建数据库，可忽略',
      databaseNotReady: '数据库连接尚未初始化，请在应用启动完成后重试诊断',
      restartForMigration: '重启应用以执行数据库迁移；若仍失败，请备份后检查数据库',
      checkDatabasePermissions: '检查数据库文件权限，或删除后让应用重建',
      checkConfigDirAccess: '检查配置目录的访问权限',
    },
  },
  en: {
    runner: {
      overallTimeout: (seconds) => `All checks timed out (${seconds}s)`,
      checkTimeout: (seconds) => `Check timed out (${seconds}s)`,
      timeoutSuggestion: 'The network or an external process may be slow. You can try again.',
      skippedNetwork: 'Skipped (network checks are off for this run)',
      checkThrew: 'The check itself failed',
      checkThrewSuggestion: 'See the details to troubleshoot. If it keeps happening, report it.',
    },
    names: {
      nodeVersion: 'Node.js version',
      configDir: 'Data folder',
      database: 'SQLite database',
      diskUsage: 'Disk usage',
      configDirSize: 'Data folder size',
      browserRelay: 'Browser Relay',
      providerConnectivity: 'Provider connectivity',
      providerHealth: 'Provider health',
      quickModelAuth: 'Fast model sign-in',
      quickModelHealth: 'Fast model health',
      hooksConfig: 'Hooks configuration',
      hooksConfigOf: (source) => `${source} hooks configuration`,
      appVersion: 'App version',
      providerHealthMonitor: 'Provider health monitor',
    },
    network: {
      noApiKey: 'No API key configured',
      connectFailed: 'Connection failed',
      summary: (_, message) => message,
      suggestion: (_, suggestion) => suggestion,
      internalError: (message) => `Internal error: ${message}`,
      checkException: 'Check failed unexpectedly',
    },
    providerHealth: {
      healthy: 'Healthy',
      degraded: 'Degraded',
      recovering: 'Recovering',
      unavailable: 'Unavailable',
      unknown: 'Unknown',
      noRuntimeData: 'No runtime data yet (no API request has been made since the app started)',
      degradedSuggestion: 'Error rate is elevated. Watch it and consider switching provider.',
      recoveringSuggestion: 'Recovering. It returns to healthy after 3 successful requests in a row.',
      unavailableSuggestion: 'Error rate is above 70%. Consider switching to another provider for now.',
    },
    version: {
      updateServiceMissing: 'Update check is not available here (CLI mode)',
      updateAvailable: (current, latest) => `Update available: ${current} → ${latest}`,
      updateSuggestion: 'Select "Check for updates" in Settings, or download the new version.',
      upToDate: (current) => `Up to date (v${current})`,
      checkFailed: (message) => message ? `Update check failed: ${message}` : 'Update check failed',
      checkFailedSuggestion: (current) => `Probably a network issue; safe to ignore. Current version v${current}`,
    },
    mcp: {
      listName: 'MCP servers',
      toolCount: (n) => `${n} tools`,
      resourceCount: (n) => `${n} resources`,
      connected: 'Connected',
      lazy: 'Loads on first use (not called yet)',
      connecting: 'Connecting',
      connectingSuggestion: 'If it stays here for long, check that the server is actually starting.',
      disconnected: 'Not connected',
      disconnectedSuggestion: 'To use it right away, connect it manually in the MCP panel.',
      error: 'Connection error',
      errorSuggestion: 'Check the server command, network and dependencies. See details for the error.',
      noServers: 'No MCP server configured yet',
    },
    hooks: {
      notConfigured: 'Not configured (no file)',
      jsonParseFailed: 'JSON could not be parsed',
      jsonParseSuggestion: 'Check the JSON syntax (quotes, commas, matching brackets).',
      loaded: (count) => (count === 1 ? '1 hook loaded' : `${count} hooks loaded`),
      noHooks: 'File is valid but defines no hooks',
      parseError: 'Could not read the configuration',
      parseErrorSuggestion: 'See the parse error in details above.',
    },
    quickModel: {
      authFailed: (provider, model, status) =>
        `Fast model (${provider} / ${model}) sign-in failed (HTTP ${status}). The API key may be invalid or expired.`,
      authFailedSuggestion: 'Update the API key for this provider in model settings.',
      noRecentFailure: 'No recent fast model failures',
      modelLabel: (provider, model) => ` (${provider} / ${model})`,
      statusLabel: (status) => `, HTTP ${status}`,
      invalidResponse: ' returned an unexpected response format',
      callFailed: (reason) => ` call failed: ${enCallFailures[reason]}`,
      degraded: (modelLabel, reasonLabel, statusLabel) =>
        `Fast model${modelLabel}${reasonLabel}${statusLabel}. Memory decisions or write-back may be degraded.`,
      degradedSuggestion: "Check the provider's endpoint, model compatibility and service status, then try again.",
    },
    browserRelay: {
      connected: 'Connected',
      error: 'Connection error',
      listening: 'Waiting for the browser extension to connect',
      stopped: 'Stopped',
      unsupported: 'Browser Relay is unavailable in this version',
      reinstall: 'The connected extension could not be found. Reinstall or reload the bundled extension before the next run.',
      reload: 'Reload the extension included with this version and run diagnostics again. Protocol and feature compatibility checks are required.',
      pair: 'Open Chrome, reload the bundled extension and wait for automatic pairing.',
      restore: 'Restore the bundled Browser Relay extension before enabling browser tasks.',
      start: 'Start Browser Relay in the browser panel. Run diagnostics again once the extension connects.',
      switchBrowser: 'Use a version with Browser Relay or choose the isolated managed browser.',
    },
    environment: {
      folderFound: 'Found',
      folderMissing: 'Data folder not found',
      databaseMissing: 'Database not found',
      databaseUnchecked: 'Check unavailable',
      normal: 'Normal',
      needsRepair: 'Needs repair',
      readOnly: 'Read-only',
      readOnlySuggestion: 'You can still browse and search history. New sessions, memory updates and runs are unavailable while the database is read-only. Damaged files are kept in isolation.',
      restoreSuggestion: 'The app will try to restore the database from a backup on next launch. Damaged files are kept in isolation.',
      databaseUnreadable: 'Cannot read database',
      checked: 'Checked',
      diskUnavailable: 'Cannot check disk usage',
      upgradeNode: 'Upgrade Node.js to version 18 or later.',
      configDirAutoCreated: 'The app creates the config folder on first launch; you can ignore this warning.',
      databaseAutoCreated: 'The app creates the database on first run; you can ignore this.',
      databaseNotReady: 'The database connection is not ready yet. Run diagnostics again after the app finishes starting.',
      restartForMigration: 'Restart the app to run the database migration. If it still fails, back up and inspect the database.',
      checkDatabasePermissions: 'Check the database file permissions, or delete it and let the app rebuild it.',
      checkConfigDirAccess: 'Check access permissions on the config folder.',
    },
  },
};

/** 当前界面语言下的诊断文案。每次生成报告时取一次，语言切换后下一份报告即生效。 */
export function doctorCopy(language = readUiLanguage()): DoctorCopy {
  return DOCTOR_COPY[language];
}
