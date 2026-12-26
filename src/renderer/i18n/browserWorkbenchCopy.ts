import type { Language } from './index';
import type { PluralTemplates } from './interpolate';
import { interpolatePlural } from './interpolate';
import { localOpsEn, localOpsZh } from './localOps';
import { punctuationEn, punctuationZh } from './punctuation';

export type BrowserWorkbenchDesktopIssueCode =
  | 'not_desktop_runtime'
  | 'capabilities_missing'
  | 'browser_context_unsupported'
  | 'screen_capture_unsupported'
  | 'screen_capture_denied'
  | 'screen_capture_needs_restart'
  | 'screen_capture_wrong_bundle_id'
  | 'screen_capture_unconfirmed'
  | 'accessibility_unsupported'
  | 'accessibility_denied'
  | 'accessibility_needs_restart'
  | 'accessibility_wrong_bundle_id'
  | 'accessibility_unconfirmed'
  | 'collector_status_missing'
  | 'collector_not_running';

export type BrowserWorkbenchBlockedFact =
  | { kind: 'managed_not_running' }
  | { kind: 'desktop_issues'; issues: BrowserWorkbenchDesktopIssueCode[] };

interface BrowserSessionCopy {
  permissions: {
    screenCaptureName: string;
    accessibilityName: string;
    notProbed: string;
    granted: string;
    denied: string;
    needsRestart: string;
    wrongBundle: string;
    unsupported: string;
    unconfirmed: string;
    detailNotProbed: (label: string) => string;
    detailUnknown: (label: string) => string;
    detailDenied: (label: string) => string;
    detailNeedsRestart: (label: string) => string;
    detailWrongBundle: (label: string) => string;
    detailUnsupported: (label: string) => string;
  };
  readiness: {
    screenCaptureLabel: string;
    accessibilityLabel: string;
    browserContextLabel: string;
    collectorLabel: string;
    computerSurfaceLabel: string;
    supported: string;
    unsupported: string;
    unknown: string;
    collecting: string;
    stopped: string;
    unavailable: string;
    backgroundAccessibility: string;
    foregroundFallback: string;
    browserContextSupportedDetail: string;
    browserContextUnsupportedDetail: string;
    browserContextUnknownDetail: string;
    collectorUnknownDetail: string;
    computerSurfaceBackgroundDetail: string;
    computerSurfaceForegroundDetail: string;
    computerSurfaceUnknownDetail: string;
  };
  blocked: {
    managedDetail: string;
    managedDetailWithTools: (browserTool: string, computerTool: string) => string;
    managedHint: string;
    desktopDetailPrefix: string;
    desktopDetailSuffix: string;
    desktopHint: string;
    issues: Record<BrowserWorkbenchDesktopIssueCode, string>;
  };
  repair: {
    launchManagedBrowser: string;
    launchManagedBrowserVisible: string;
    openScreenCaptureSettings: string;
    openAccessibilitySettings: string;
    startDesktopCollector: string;
    openDesktopPanel: string;
  };
  actionFailed: string;
}

const zhPermStatus = localOpsZh.localOps.computerUse.status;
const enPermStatus = localOpsEn.localOps.computerUse.status;

const BROWSER_SESSION_ZH: BrowserSessionCopy = {
  permissions: {
    screenCaptureName: localOpsZh.localOps.computerUse.permScreenRecording,
    accessibilityName: localOpsZh.localOps.computerUse.permAccessibility,
    notProbed: zhPermStatus.notProbed,
    granted: zhPermStatus.granted,
    denied: zhPermStatus.denied,
    needsRestart: zhPermStatus.needsRestart,
    wrongBundle: zhPermStatus.wrongBundle,
    unsupported: zhPermStatus.unsupported,
    unconfirmed: zhPermStatus.unconfirmed,
    detailNotProbed: (label) =>
      `${label}尚未主动探测；为了避免自动触发系统权限检查，只在点击检查/授权入口后刷新。`,
    detailUnknown: (label) => `${label}状态未确认。`,
    detailDenied: (label) => `${label}未授权。`,
    detailNeedsRestart: (label) => `${label}授权后需要重启 Agent Neo。`,
    detailWrongBundle: (label) => `${label}授权落在了另一个 bundle id 上，请给当前包重新授权。`,
    detailUnsupported: (label) => `${label}在当前平台不支持。`,
  },
  readiness: {
    screenCaptureLabel: 'Screen Capture',
    accessibilityLabel: 'Accessibility',
    browserContextLabel: 'Browser Context',
    collectorLabel: 'Collector',
    computerSurfaceLabel: 'Computer Surface',
    supported: '支持',
    unsupported: '不支持',
    unknown: '未知',
    collecting: '采集中',
    stopped: '已停止',
    unavailable: '不可用',
    backgroundAccessibility: '后台 Accessibility',
    foregroundFallback: '前台窗口兜底',
    browserContextSupportedDetail: '当前桌面 runtime 可以读取前台浏览器 URL / title。',
    browserContextUnsupportedDetail: '当前桌面 runtime 不能读取浏览器上下文。',
    browserContextUnknownDetail: '尚未读到 desktop runtime capabilities。',
    collectorUnknownDetail: 'collector 状态未返回。',
    computerSurfaceBackgroundDetail: 'Computer Use 会通过 macOS Accessibility 操作指定 app/window。',
    computerSurfaceForegroundDetail: 'Computer Use 会作用于当前前台 app/window；没有后台隔离。',
    computerSurfaceUnknownDetail: 'Computer Surface 状态未返回。',
  },
  blocked: {
    managedDetail: '托管浏览器还没启动，本轮如果走浏览器操作 / 桌面操作的智能浏览器路径会直接失败。',
    managedDetailWithTools: (browserTool, computerTool) =>
      `托管浏览器还没启动，本轮如果走 ${browserTool} / ${computerTool} 的智能浏览器路径会直接失败。`,
    managedHint: '先启动托管浏览器；如果你是想借当前桌面上的浏览器标签页，改选 Desktop。',
    desktopDetailPrefix: '当前桌面浏览器上下文未就绪：',
    desktopDetailSuffix: '。',
    desktopHint: '先确认权限并启动采集；权限未确认时不会后台自动探测，点击检查/授权入口后再刷新。',
    issues: {
      not_desktop_runtime: '当前不是桌面 runtime',
      capabilities_missing: 'desktop capabilities 未返回',
      browser_context_unsupported: 'browser context 不支持',
      screen_capture_unsupported: '屏幕录制不支持',
      screen_capture_denied: '屏幕录制未授权',
      screen_capture_needs_restart: '屏幕录制需重启',
      screen_capture_wrong_bundle_id: '屏幕录制Bundle 不匹配',
      screen_capture_unconfirmed: '屏幕录制未确认',
      accessibility_unsupported: '辅助功能不支持',
      accessibility_denied: '辅助功能未授权',
      accessibility_needs_restart: '辅助功能需重启',
      accessibility_wrong_bundle_id: '辅助功能Bundle 不匹配',
      accessibility_unconfirmed: '辅助功能未确认',
      collector_status_missing: 'collector 状态未返回',
      collector_not_running: 'collector 未启动',
    },
  },
  repair: {
    launchManagedBrowser: '启动 Headless',
    launchManagedBrowserVisible: '启动 Visible',
    openScreenCaptureSettings: '检查屏幕录制',
    openAccessibilitySettings: '检查辅助功能',
    startDesktopCollector: '启动采集',
    openDesktopPanel: '查看桌面状态',
  },
  actionFailed: '操作失败',
};

const BROWSER_SESSION_EN: BrowserSessionCopy = {
  permissions: {
    screenCaptureName: localOpsEn.localOps.computerUse.permScreenRecording,
    accessibilityName: localOpsEn.localOps.computerUse.permAccessibility,
    notProbed: enPermStatus.notProbed,
    granted: enPermStatus.granted,
    denied: enPermStatus.denied,
    needsRestart: enPermStatus.needsRestart,
    wrongBundle: enPermStatus.wrongBundle,
    unsupported: enPermStatus.unsupported,
    unconfirmed: enPermStatus.unconfirmed,
    detailNotProbed: (label) =>
      `${label} has not been checked yet. To avoid triggering a system prompt automatically, it only refreshes after you click a check or permission button.`,
    detailUnknown: (label) => `${label} status is unconfirmed.`,
    detailDenied: (label) => `${label} is not granted.`,
    detailNeedsRestart: (label) => `Restart Agent Neo after granting ${label}.`,
    detailWrongBundle: (label) => `${label} was granted to a different app bundle. Grant it again for this running app.`,
    detailUnsupported: (label) => `${label} is not supported on this platform.`,
  },
  readiness: {
    screenCaptureLabel: 'Screen Recording',
    accessibilityLabel: 'Accessibility',
    browserContextLabel: 'Browser context',
    collectorLabel: 'Activity monitoring',
    computerSurfaceLabel: 'Desktop control',
    supported: 'Supported',
    unsupported: 'Unsupported',
    unknown: 'Unknown',
    collecting: 'Running',
    stopped: 'Stopped',
    unavailable: 'Unavailable',
    backgroundAccessibility: 'Background Accessibility',
    foregroundFallback: 'Foreground fallback',
    browserContextSupportedDetail: 'The desktop app can read the frontmost browser URL and title.',
    browserContextUnsupportedDetail: 'The desktop app cannot read browser context here.',
    browserContextUnknownDetail: 'Desktop capabilities have not been read yet.',
    collectorUnknownDetail: 'Activity monitoring status was not returned.',
    computerSurfaceBackgroundDetail: 'Computer Use operates the target app window through macOS Accessibility.',
    computerSurfaceForegroundDetail: 'Computer Use acts on the frontmost app window without background isolation.',
    computerSurfaceUnknownDetail: 'Desktop control status was not returned.',
  },
  blocked: {
    managedDetail: 'The managed browser is not running yet, so browser actions in this turn will fail.',
    managedDetailWithTools: () =>
      'The managed browser is not running yet, so browser actions in this turn will fail.',
    managedHint: 'Start the managed browser first, or switch to Desktop to use a browser tab already open on your computer.',
    desktopDetailPrefix: 'Desktop browser context is not ready: ',
    desktopDetailSuffix: '.',
    desktopHint: 'Confirm permissions and start activity monitoring first. Unconfirmed permissions are not checked automatically; click a permission button, then refresh.',
    issues: {
      not_desktop_runtime: 'this is not the desktop app',
      capabilities_missing: 'desktop capabilities were not returned',
      browser_context_unsupported: 'browser context is not supported',
      screen_capture_unsupported: 'Screen Recording is not supported',
      screen_capture_denied: 'Screen Recording is not granted',
      screen_capture_needs_restart: 'Screen Recording needs a restart',
      screen_capture_wrong_bundle_id: 'Screen Recording bundle mismatch',
      screen_capture_unconfirmed: 'Screen Recording is unconfirmed',
      accessibility_unsupported: 'Accessibility is not supported',
      accessibility_denied: 'Accessibility is not granted',
      accessibility_needs_restart: 'Accessibility needs a restart',
      accessibility_wrong_bundle_id: 'Accessibility bundle mismatch',
      accessibility_unconfirmed: 'Accessibility is unconfirmed',
      collector_status_missing: 'activity monitoring status was not returned',
      collector_not_running: 'activity monitoring is not running',
    },
  },
  repair: {
    launchManagedBrowser: 'Start in background',
    launchManagedBrowserVisible: 'Start visible window',
    openScreenCaptureSettings: 'Check Screen Recording',
    openAccessibilitySettings: 'Check Accessibility',
    startDesktopCollector: 'Start activity monitoring',
    openDesktopPanel: 'View desktop status',
  },
  actionFailed: 'Action failed',
};

export const browserSessionCopy: Record<Language, BrowserSessionCopy> = {
  zh: BROWSER_SESSION_ZH,
  en: BROWSER_SESSION_EN,
};

export function formatBrowserWorkbenchBlockedState(
  fact: BrowserWorkbenchBlockedFact | null | undefined,
  language: Language,
): { detail: string; hint: string } | null {
  if (!fact) return null;
  const copy = browserSessionCopy[language].blocked;
  if (fact.kind === 'managed_not_running') {
    return {
      detail: copy.managedDetail,
      hint: copy.managedHint,
    };
  }
  const sep = language === 'en' ? punctuationEn.punctuation.listSeparator : punctuationZh.punctuation.listSeparator;
  const issuesText = fact.issues.map((code) => copy.issues[code]).join(sep);
  return {
    detail: `${copy.desktopDetailPrefix}${issuesText}${copy.desktopDetailSuffix}`,
    hint: copy.desktopHint,
  };
}

export type BrowserSurfaceNoticeCode =
  | { code: 'opened_isolated' }
  | { code: 'launched' }
  | { code: 'account_refreshed' }
  | { code: 'closed' }
  | { code: 'relay_started' }
  | { code: 'relay_stopped' }
  | { code: 'extension_opened' }
  | { code: 'profiles_scanned'; count: number }
  | { code: 'cookies_imported'; appName: string; profileName: string; importedCookieCount: number; domainCount: number }
  | { code: 'cookies_cleared' };

export type BrowserSurfaceErrorCode =
  | { code: 'action_failed' }
  | { code: 'select_profile_required' }
  | { code: 'profile_unavailable' }
  | { code: 'domain_required' }
  | { code: 'cookie_import_failed' }
  | { code: 'host_message'; message: string };

interface BrowserSurfaceCopy {
  bridgeStatus: {
    unknown: string;
    connected: string;
    listening: string;
    stopped: string;
    error: string;
    unavailable: string;
  };
  managedTitle: string;
  managedSubtitle: string;
  openButton: string;
  launchVisibleButton: string;
  refreshAccountButton: string;
  closeBrowserButton: string;
  noSession: string;
  relaySubtitle: string;
  portLabel: string;
  tokenLabel: string;
  extensionLabel: string;
  leasedLabel: string;
  notStarted: string;
  notGenerated: string;
  bundled: string;
  notFound: string;
  startRelayButton: string;
  openExtensionButton: string;
  stopButton: string;
  relayWizard: string;
  reuseLoginTitle: string;
  reuseLoginSubtitle: string;
  refreshProfilesButton: string;
  importSelectedButton: string;
  clearCookiesButton: string;
  scanningProfiles: string;
  noProfilesFound: string;
  lastImportLabel: string;
  lastImportSummary: (cookieCount: number, domainCount: number) => string;
  loginSummaryTitle: string;
  noCookieDomains: string;
  accountNotRefreshed: string;
  notices: {
    openedIsolated: string;
    launched: string;
    accountRefreshed: string;
    closed: string;
    relayStarted: string;
    relayStopped: string;
    extensionOpened: string;
    profilesScanned: PluralTemplates;
    cookiesImported: (appName: string, profileName: string, cookieCount: number, domainCount: number) => string;
    cookiesCleared: string;
  };
  errors: {
    actionFailed: string;
    selectProfileRequired: string;
    profileUnavailable: string;
    cookieImportFailed: string;
  };
}

const BROWSER_SURFACE_ZH: BrowserSurfaceCopy = {
  bridgeStatus: {
    unknown: '未知',
    connected: '已连接',
    listening: '等待扩展',
    stopped: '未启动',
    error: '异常',
    unavailable: '不可用',
  },
  managedTitle: '托管浏览器',
  managedSubtitle: 'System Chrome CDP + run-scoped isolated profile',
  openButton: '打开',
  launchVisibleButton: '启动 Visible',
  refreshAccountButton: '刷新账号摘要',
  closeBrowserButton: '关闭浏览器',
  noSession: '还没有浏览器 session。',
  relaySubtitle: '接真实 Chrome 标签页和现有登录态',
  portLabel: 'Port',
  tokenLabel: 'Token',
  extensionLabel: 'Extension',
  leasedLabel: 'Leased',
  notStarted: '未启动',
  notGenerated: '未生成',
  bundled: '已打包',
  notFound: '未找到',
  startRelayButton: '启动 Relay',
  openExtensionButton: '打开扩展目录',
  stopButton: '停止',
  relayWizard: '向导：1) 启动 Relay → 2) Chrome 加载扩展 → 3) Agent 请求 Relay lease → 4) 只在扩展 popup 中选择当前 tab，并确认 domain、action 和有效期。Neo 不会列出你的其他标签或拿到原生 tab id。',
  reuseLoginTitle: '复用浏览器登录',
  reuseLoginSubtitle: '从本机 Chrome / Edge / Brave / Arc… 导入 Cookie 到托管浏览器（需钥匙串授权，不保存登录凭据）',
  refreshProfilesButton: '刷新 profile 列表',
  importSelectedButton: '导入选中 profile',
  clearCookiesButton: '清除托管 Cookie',
  scanningProfiles: '正在扫描本机浏览器 profile…',
  noProfilesFound: '未发现可用 Chromium profile。请确认已安装并运行过对应浏览器，或改用 Chrome Relay。',
  lastImportLabel: '上次导入',
  lastImportSummary: (cookieCount, domainCount) => `${cookieCount} cookies / ${domainCount} domains`,
  loginSummaryTitle: '登录态摘要',
  noCookieDomains: '暂无 cookie domain。登录网站后刷新账号摘要。',
  accountNotRefreshed: '尚未刷新账号状态摘要。这里不会显示登录凭据。',
  notices: {
    openedIsolated: '已在本次隔离的托管浏览器打开。关闭后会清理临时 profile。',
    launched: '托管浏览器已启动。',
    accountRefreshed: '账号状态摘要已刷新。',
    closed: '托管浏览器已关闭，隔离 profile 已进入清理。',
    relayStarted: '本机 Chrome Relay 已启动。',
    relayStopped: '本机 Chrome Relay 已停止。',
    extensionOpened: '已打开扩展目录。Chrome 里用「加载已解压的扩展程序」选择这个目录。',
    profilesScanned: {
      one: '已扫描 {count} 个浏览器 profile（macOS Chromium 系）。',
      other: '已扫描 {count} 个浏览器 profile（macOS Chromium 系）。',
    },
    cookiesImported: (appName, profileName, cookieCount, domainCount) =>
      `已从 ${appName} / ${profileName} 导入 ${cookieCount} 条 Cookie`
      + (domainCount ? `（${domainCount} 个 domain）` : '')
      + '。托管浏览器已 reload。',
    cookiesCleared: '已清除托管浏览器 Cookie。',
  },
  errors: {
    actionFailed: '操作失败',
    selectProfileRequired: '请先选择一个可导入的浏览器 profile。',
    profileUnavailable: '该 profile 当前不可用。',
    cookieImportFailed: 'Cookie 导入失败。可改用 Chrome Relay 附着已登录标签。',
  },
};

const BROWSER_SURFACE_EN: BrowserSurfaceCopy = {
  bridgeStatus: {
    unknown: 'Unknown',
    connected: 'Connected',
    listening: 'Waiting for extension',
    stopped: 'Stopped',
    error: 'Error',
    unavailable: 'Unavailable',
  },
  managedTitle: 'Managed browser',
  managedSubtitle: 'System Chrome via CDP · isolated temporary session',
  openButton: 'Open',
  launchVisibleButton: 'Start visible window',
  refreshAccountButton: 'Refresh sign-in summary',
  closeBrowserButton: 'Close browser',
  noSession: 'No browser session yet.',
  relaySubtitle: 'Connect to your real Chrome tab and existing sign-in',
  portLabel: 'Port',
  tokenLabel: 'Token',
  extensionLabel: 'Extension',
  leasedLabel: 'Attached tabs',
  notStarted: 'Not started',
  notGenerated: 'Not generated',
  bundled: 'Bundled',
  notFound: 'Not found',
  startRelayButton: 'Start Relay',
  openExtensionButton: 'Open extension folder',
  stopButton: 'Stop',
  relayWizard: 'Steps: 1) Start Relay -> 2) Load the extension in Chrome -> 3) Let Neo request tab access -> 4) Pick only the current tab in the extension popup and confirm the site, allowed actions, and duration. Neo never lists your other tabs or sees native tab IDs.',
  reuseLoginTitle: 'Reuse browser sign-in',
  reuseLoginSubtitle: 'Import cookies from local Chrome / Edge / Brave / Arc into the managed browser (requires Keychain permission; passwords are never saved)',
  refreshProfilesButton: 'Refresh browser list',
  importSelectedButton: 'Import selected',
  clearCookiesButton: 'Clear managed cookies',
  scanningProfiles: 'Scanning local browsers...',
  noProfilesFound: 'No usable Chromium browsers found. Make sure a supported browser is installed and has been opened, or use Chrome Relay instead.',
  lastImportLabel: 'Last import',
  lastImportSummary: (cookieCount, domainCount) =>
    `${cookieCount} ${cookieCount === 1 ? 'cookie' : 'cookies'} / ${domainCount} ${domainCount === 1 ? 'domain' : 'domains'}`,
  loginSummaryTitle: 'Sign-in summary',
  noCookieDomains: 'No cookie domains yet. Sign in to a site, then refresh the summary.',
  accountNotRefreshed: 'Sign-in summary has not been refreshed yet. Passwords and credentials are never shown here.',
  notices: {
    openedIsolated: 'Opened in an isolated managed browser window. Temporary session data will be cleared when closed.',
    launched: 'Managed browser started.',
    accountRefreshed: 'Sign-in summary refreshed.',
    closed: 'Managed browser closed. Temporary session data is being cleared.',
    relayStarted: 'Local Chrome Relay started.',
    relayStopped: 'Local Chrome Relay stopped.',
    extensionOpened: 'Extension folder opened. In Chrome, choose "Load unpacked" and select this folder.',
    profilesScanned: {
      one: 'Scanned {count} local Chromium browser account.',
      other: 'Scanned {count} local Chromium browser accounts.',
    },
    cookiesImported: (appName, profileName, cookieCount, domainCount) => {
      const cookiePart = `${cookieCount} ${cookieCount === 1 ? 'cookie' : 'cookies'}`;
      const domainPart = domainCount
        ? ` (${domainCount} ${domainCount === 1 ? 'domain' : 'domains'})`
        : '';
      return `Imported ${cookiePart}${domainPart} from ${appName} / ${profileName}. The managed browser has been reloaded.`;
    },
    cookiesCleared: 'Cleared managed browser cookies.',
  },
  errors: {
    actionFailed: 'Action failed',
    selectProfileRequired: 'Select an available browser account first.',
    profileUnavailable: 'That browser account is currently unavailable.',
    cookieImportFailed: 'Cookie import failed. You can use Chrome Relay to attach a signed-in tab instead.',
  },
};

export const browserSurfaceCopy: Record<Language, BrowserSurfaceCopy> = {
  zh: BROWSER_SURFACE_ZH,
  en: BROWSER_SURFACE_EN,
};

export function renderBrowserSurfaceNotice(notice: BrowserSurfaceNoticeCode, language: Language): string {
  const copy = browserSurfaceCopy[language].notices;
  switch (notice.code) {
    case 'opened_isolated':
      return copy.openedIsolated;
    case 'launched':
      return copy.launched;
    case 'account_refreshed':
      return copy.accountRefreshed;
    case 'closed':
      return copy.closed;
    case 'relay_started':
      return copy.relayStarted;
    case 'relay_stopped':
      return copy.relayStopped;
    case 'extension_opened':
      return copy.extensionOpened;
    case 'profiles_scanned':
      return interpolatePlural(copy.profilesScanned, notice.count);
    case 'cookies_imported':
      return copy.cookiesImported(
        notice.appName,
        notice.profileName,
        notice.importedCookieCount,
        notice.domainCount,
      );
    case 'cookies_cleared':
      return copy.cookiesCleared;
  }
}

export function renderBrowserSurfaceError(
  error: BrowserSurfaceErrorCode,
  language: Language,
  domainRequiredMessage: string,
): string {
  const copy = browserSurfaceCopy[language].errors;
  switch (error.code) {
    case 'action_failed':
      return copy.actionFailed;
    case 'select_profile_required':
      return copy.selectProfileRequired;
    case 'profile_unavailable':
      return copy.profileUnavailable;
    case 'domain_required':
      return domainRequiredMessage;
    case 'cookie_import_failed':
      return copy.cookieImportFailed;
    case 'host_message':
      return error.message;
  }
}

interface NativeDesktopErrorCopy {
  actionFailed: string;
  requestFailed: (status: number) => string;
}

export const nativeDesktopErrorCopy: Record<Language, NativeDesktopErrorCopy> = {
  zh: {
    actionFailed: '操作失败',
    requestFailed: (status) => `请求失败: ${status}`,
  },
  en: {
    actionFailed: 'Action failed',
    requestFailed: (status) => `Request failed: ${status}`,
  },
};
