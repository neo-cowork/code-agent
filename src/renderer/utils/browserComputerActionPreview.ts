import { getBrowserComputerActionPreviewMessages } from '../i18n/browserComputerActionPreview';
import type { Language } from '../i18n';
import { useAppStore } from '../stores/appStore';
import type { ToolCall } from '@shared/contract';
import {
  redactBrowserComputerInputPayloadsInValue,
  sanitizeBrowserComputerMetadata,
  summarizeBrowserComputerSecretScope,
} from '@shared/utils/browserComputerRedaction';
import {
  getBrowserComputerActionCatalogEntry,
  isBrowserScopedComputerUseAction,
  normalizeBrowserComputerCatalogToolName,
  type BrowserComputerActionCatalogEntry,
  type BrowserComputerCatalogApprovalKind,
  type BrowserComputerCatalogEvidenceKind,
  type BrowserComputerCatalogRisk,
  type BrowserComputerCatalogSafeRecovery,
  type BrowserComputerCatalogScope,
  type BrowserComputerCatalogTool,
} from '@shared/utils/browserComputerActionCatalog';

type Messages = ReturnType<typeof getBrowserComputerActionPreviewMessages>;

function getBrowserComputerPreviewToolName(toolName: string): 'browser_action' | 'computer_use' | null {
  if (toolName === 'computer_use') return toolName;

  const catalogTool = normalizeBrowserComputerCatalogToolName(toolName);
  return catalogTool === 'browser_action' ? catalogTool : null;
}

function getPreviewLocale(): Language {
  return useAppStore.getState().language === 'en' ? 'en' : 'zh';
}

type BrowserComputerActionRisk = BrowserComputerCatalogRisk;

export interface BrowserComputerActionPreview {
  surface: 'browser' | 'computer';
  tool: BrowserComputerCatalogTool;
  action: string;
  summary: string;
  target?: string | null;
  risk: BrowserComputerActionRisk;
  riskLabel: string;
  scope: BrowserComputerCatalogScope;
  requiresManagedSession: boolean;
  evidenceKind: BrowserComputerCatalogEvidenceKind;
  approvalKind: BrowserComputerCatalogApprovalKind;
  safeRecovery: BrowserComputerCatalogSafeRecovery;
  traceId?: string | null;
  mode?: string | null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** 与 host 目录同一口径（`action ?? operation`）：给了 action 就用 action，没给才看 operation（cua 状态工具只带 operation）；取不到记 unknown。 */
function previewActionOf(args: Record<string, unknown>): string {
  return asString(args.action ?? args.operation) || 'unknown';
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function truncate(value: string, maxLength = 72): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 3)}...` : value;
}

function formatUrlTarget(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return `${parsed.hostname}${truncate(path, 36)}`;
  } catch {
    return truncate(url);
  }
}

function formatSelector(args: Record<string, unknown>): string | null {
  const targetRef = formatTargetRefTarget(args.targetRef);
  if (targetRef) return targetRef;

  const axPath = asString(args.axPath);
  if (axPath) return `axPath ${truncate(axPath, 40)}`;

  const selector = asString(args.selector);
  if (selector) return selector;

  const role = asString(args.role);
  const name = asString(args.name);
  if (role && name) return `${role} "${truncate(name, 40)}"`;
  if (role) return role;

  const text = asString(args.text);
  if (text) return `"${truncate(text, 40)}"`;

  const x = asNumber(args.x);
  const y = asNumber(args.y);
  if (x !== null && y !== null) return `${x},${y}`;

  return null;
}

function formatSelectorWithoutInputText(args: Record<string, unknown>): string | null {
  const { text: _text, ...targetArgs } = args;
  return formatSelector(targetArgs);
}

function formatTargetRefTarget(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return `targetRef ${truncate(value.trim(), 36)}`;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const label = asString(record.name)
    || asString(record.textHint)
    || asString(record.selector)
    || asString(record.refId)
    || 'target';
  const source = asString(record.source) || 'ref';
  const age = formatTargetRefAge(record.capturedAtMs);
  const snapshot = asString(record.snapshotId);
  return [
    truncate(label, 42),
    source,
    age,
    snapshot ? truncate(snapshot, 28) : null,
  ].filter(Boolean).join(' · ');
}

function formatTargetRefAge(capturedAtMs: unknown): string | null {
  if (typeof capturedAtMs !== 'number' || !Number.isFinite(capturedAtMs)) {
    return null;
  }
  const ageMs = Math.max(0, Date.now() - capturedAtMs);
  if (ageMs < 1000) {
    return '<1s old';
  }
  if (ageMs < 60_000) {
    return `${Math.floor(ageMs / 1000)}s old`;
  }
  return `${Math.floor(ageMs / 60_000)}m old`;
}

function formatDesktopElementTarget(args: Record<string, unknown>): string | null {
  const axPath = asString(args.axPath);
  if (axPath) return `axPath ${truncate(axPath, 40)}`;

  const selector = asString(args.selector);
  if (selector) return selector;

  const role = asString(args.role);
  const name = asString(args.name);
  if (role && name) return `${role} "${truncate(name, 40)}"`;
  if (role) return role;
  if (name) return `"${truncate(name, 40)}"`;

  return null;
}

function formatWindowLocalPoint(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const x = asNumber(record.x);
  const y = asNumber(record.y);
  return x !== null && y !== null ? `windowLocal ${x},${y}` : null;
}

function formatBackgroundWindowTarget(args: Record<string, unknown>, metadata?: Record<string, unknown>): string | null {
  const windowRef = asString(args.windowRef) || asString(metadata?.targetWindowRef);
  if (windowRef) {
    return `windowRef ${truncate(windowRef, 48)}`;
  }

  const pid = asNumber(args.pid) ?? asNumber(metadata?.targetPid);
  const windowId = asNumber(args.windowId) ?? asNumber(metadata?.targetWindowId);
  const windowLocal = formatWindowLocalPoint(args.windowLocalPoint)
    || formatWindowLocalPoint(metadata?.windowLocalPoint);
  const windowX = asNumber(args.windowX);
  const windowY = asNumber(args.windowY);
  const windowPoint = windowLocal || (windowX !== null && windowY !== null ? `windowLocal ${windowX},${windowY}` : null);
  const parts = [
    pid !== null ? `pid ${pid}` : null,
    windowId !== null ? `window ${windowId}` : null,
    windowPoint,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(' · ') : null;
}

function hasBackgroundWindowTarget(args: Record<string, unknown>, metadata?: Record<string, unknown>): boolean {
  return !!formatBackgroundWindowTarget(args, metadata);
}

function formatTypedText(args: Record<string, unknown>, messages: Messages): string {
  if (asString(args.secretRef)) {
    return 'secretRef';
  }
  const text = asString(args.text);
  return text ? messages.charCount(text.length) : messages.textFallback;
}

function isInputPayloadAction(action: string): boolean {
  return action === 'type'
    || action === 'smart_type'
    || action === 'fill_form'
    || action === 'upload_file'
    || action === 'export_storage_state'
    || action === 'import_storage_state';
}

function getTraceMetadata(toolCall: Pick<ToolCall, 'result'>): {
  traceId: string | null;
  mode: string | null;
} {
  const metadata = toolCall.result?.metadata;
  const trace = metadata?.workbenchTrace as { id?: unknown; mode?: unknown } | undefined;
  return {
    traceId: asString(metadata?.traceId) || asString(trace?.id),
    mode: asString(trace?.mode),
  };
}

function getComputerMode(
  args: Record<string, unknown>,
  metadata?: Record<string, unknown>,
  traceMode?: string | null,
): string | null {
  return traceMode
    || asString(metadata?.computerSurfaceMode)
    || asString(args.mode)
    || (metadata?.foregroundFallback ? 'foreground_fallback' : null)
    || (hasBackgroundWindowTarget(args, metadata) ? 'background_cgevent' : null)
    || (metadata?.backgroundSurface ? 'background_ax' : null);
}

function getCatalogRiskLabel(
  catalog: BrowserComputerActionCatalogEntry,
  mode: string | null,
  messages: Messages,
  metadata?: Record<string, unknown>,
): string {
  if (catalog.risk === 'read') {
    return messages.readOnly;
  }
  if (catalog.scope === 'managed_browser' || catalog.scope === 'browser_scoped_computer') {
    return messages.managedBrowser;
  }
  if (mode === 'background_cgevent' || metadata?.computerSurfaceMode === 'background_cgevent') {
    return messages.backgroundInput;
  }
  if (mode === 'background_ax' || metadata?.computerSurfaceMode === 'background_ax' || metadata?.backgroundSurface) {
    return messages.backgroundAccessibility;
  }
  return messages.foregroundConfirmation;
}

function buildBrowserSummary(action: string, args: Record<string, unknown>, messages: Messages): {
  summary: string;
  target?: string | null;
} {
  switch (action) {
    case 'launch':
      return { summary: messages.launch };
    case 'close':
      return { summary: messages.close };
    case 'new_tab':
      return { summary: messages.newTab, target: formatUrlTarget(asString(args.url)) };
    case 'close_tab':
      return { summary: messages.closeTab, target: asString(args.tabId) };
    case 'switch_tab':
      return { summary: messages.switchTab, target: asString(args.tabId) };
    case 'navigate':
      return { summary: messages.navigate, target: formatUrlTarget(asString(args.url)) };
    case 'back':
      return { summary: messages.back };
    case 'forward':
      return { summary: messages.forward };
    case 'reload':
      return { summary: messages.reload };
    case 'set_viewport': {
      const width = asNumber(args.width);
      const height = asNumber(args.height);
      return {
        summary: messages.viewport,
        target: width && height ? `${width}x${height}` : null,
      };
    }
    case 'click':
      return { summary: messages.browserClick, target: formatSelector(args) };
    case 'click_text':
      return { summary: messages.clickText, target: formatSelector(args) };
    case 'type':
      return { summary: messages.browserType(formatTypedText(args, messages)), target: formatSelectorWithoutInputText(args) };
    case 'press_key':
      return { summary: messages.pressKey, target: asString(args.key) };
    case 'scroll':
      return { summary: messages.browserScroll, target: asString(args.direction) || null };
    case 'screenshot':
      return { summary: messages.screenshot, target: args.fullPage ? messages.fullPage : null };
    case 'get_content':
      return { summary: messages.getContent };
    case 'get_elements':
      return { summary: messages.getBrowserElements, target: asString(args.selector) };
    case 'get_dom_snapshot':
      return { summary: messages.getDomSnapshot };
    case 'get_a11y_snapshot':
      return { summary: messages.getA11ySnapshot };
    case 'get_workbench_state':
      return { summary: messages.getWorkbenchState };
    case 'get_account_state':
      return { summary: messages.getAccountState };
    case 'export_storage_state':
      return { summary: messages.exportStorageState, target: basename(args.storageStatePath) };
    case 'import_storage_state':
      return { summary: messages.importStorageState, target: basename(args.storageStatePath) };
    case 'wait_for_download':
      return { summary: messages.waitForDownload, target: formatSelector(args) };
    case 'upload_file':
      return { summary: messages.uploadFile, target: basename(args.uploadFilePath) || formatSelector(args) };
    case 'wait':
      return { summary: messages.wait, target: formatSelector(args) || asString(args.timeout) };
    case 'fill_form': {
      const formData = args.formData && typeof args.formData === 'object'
        ? Object.keys(args.formData as Record<string, unknown>).length
        : 0;
      return { summary: messages.fillForm, target: formData ? messages.fieldCount(formData) : null };
    }
    case 'get_logs':
      return { summary: messages.getLogs };
    case 'keep_result_page':
      return { summary: messages.keepResultPage };
    case 'wait_for_user':
      return { summary: messages.waitForUser, target: asString(args.reason) };
    default:
      return { summary: messages.browserAction };
  }
}

function buildComputerSummary(
  action: string,
  args: Record<string, unknown>,
  metadata: Record<string, unknown>,
  mode: string | null,
  messages: Messages,
): {
  summary: string;
  target?: string | null;
} {
  switch (action) {
    case 'get_state':
      return { summary: messages.getComputerState };
    case 'list_roots':
      return { summary: messages.listRoots };
    case 'execute_goal':
      return { summary: messages.executeGoal, target: asString(args.targetApp) };
    case 'observe':
      return {
        summary: args.targetApp ? messages.observeApp : messages.observeFrontWindow,
        target: asString(args.targetApp) || (args.includeScreenshot ? messages.withScreenshot : null),
      };
    case 'get_ax_elements':
      return { summary: messages.getAxElements, target: asString(args.targetApp) };
    case 'get_windows':
      return { summary: messages.getWindows, target: asString(args.targetApp) || asString(args.title) || asString(args.bundleId) };
    case 'diagnose_app':
      return { summary: messages.diagnoseApp, target: asString(args.targetApp) || asString(args.bundleId) };
    case 'click':
    case 'doubleClick':
    case 'rightClick':
      if (mode === 'background_cgevent' || hasBackgroundWindowTarget(args, metadata)) {
        return {
          summary: messages.backgroundWindowClick(action),
          target: formatBackgroundWindowTarget(args, metadata) || asString(args.targetApp) || asString(metadata?.targetApp),
        };
      }
      return {
        summary: args.targetApp && (args.axPath || args.role || args.name || args.selector) ? messages.backgroundElementClick(action) : messages.coordinateClick(action),
        target: formatSelector(args) || asString(args.targetApp),
      };
    case 'move':
      return { summary: messages.moveMouse, target: formatSelector(args) };
    case 'type':
      return { summary: messages.desktopType(formatTypedText(args, messages)), target: formatDesktopElementTarget(args) || asString(args.targetApp) };
    case 'key': {
      const modifiers = Array.isArray(args.modifiers) ? args.modifiers.join('+') : '';
      return { summary: messages.desktopKey, target: [modifiers, asString(args.key)].filter(Boolean).join('+') || null };
    }
    case 'scroll':
      return { summary: messages.desktopScroll, target: asString(args.direction) || null };
    case 'drag': {
      const from = formatSelector(args);
      const toX = asNumber(args.toX);
      const toY = asNumber(args.toY);
      const to = toX !== null && toY !== null ? `${toX},${toY}` : null;
      return { summary: messages.drag, target: [from, to].filter(Boolean).join(' -> ') || null };
    }
    case 'locate_element':
      return { summary: messages.locateElement, target: asString(args.selector) };
    case 'locate_text':
      return { summary: messages.locateText, target: asString(args.text) };
    case 'locate_role':
      return { summary: messages.locateRole, target: formatSelector(args) };
    case 'smart_click':
      return { summary: messages.smartClick, target: formatSelector(args) };
    case 'smart_type':
      return { summary: messages.smartType(formatTypedText(args, messages)), target: formatSelectorWithoutInputText(args) };
    case 'smart_hover':
      return { summary: messages.smartHover, target: formatSelector(args) };
    case 'get_elements':
      return { summary: messages.getInteractiveElements };
    default:
      // act（单步动作）、缺省与未登记的动作都用通用名，内部动作 ID 不上屏。
      return { summary: messages.computerAction, target: asString(args.targetApp) };
  }
}

/**
 * 步骤行与执行面板共用的一套动作名：同一个 action / operation 在两处叫同一个名字。
 * 面板只有动作 ID（没有完整参数），targetApp 用来区分「观察目标应用」与「观察前台窗口」。
 */
export function browserComputerActionLabel(
  surface: 'browser' | 'computer',
  action: string | undefined,
  locale?: Language,
  targetApp?: string,
): string {
  const messages = getBrowserComputerActionPreviewMessages(locale ?? getPreviewLocale());
  if (!action) return surface === 'browser' ? messages.browserAction : messages.computerAction;
  // 没有参数就分不清坐标点击 / 元素点击、也不知道输入了什么：用中性名，不套带参数的写法。
  if (action === 'type' || action === 'smart_type') return messages.typedText;
  if (surface === 'computer' && (action === 'click' || action === 'doubleClick' || action === 'rightClick')) {
    return messages.clickedAction(action);
  }
  if (surface === 'browser') {
    // 浏览器面上的事件也可能来自「浏览器内的电脑动作」（smart_click 等），浏览器词表没有时再查电脑词表。
    const browser = buildBrowserSummary(action, {}, messages).summary;
    if (browser !== messages.browserAction || !isBrowserScopedComputerUseAction(action)) return browser;
  }
  return buildComputerSummary(action, targetApp ? { targetApp } : {}, {}, null, messages).summary;
}

export function buildBrowserComputerActionPreview(
  toolCall: Pick<ToolCall, 'name' | 'arguments' | 'result'>,
  locale?: Language,
): BrowserComputerActionPreview | null {
  const toolName = getBrowserComputerPreviewToolName(toolCall.name);
  if (!toolName) {
    return null;
  }

  const args = toolCall.arguments || {};
  const action = previewActionOf(args);
  const catalog = getBrowserComputerActionCatalogEntry(toolName, action, args);
  if (!catalog) {
    return null;
  }
  const { traceId, mode } = getTraceMetadata(toolCall);
  const messages = getBrowserComputerActionPreviewMessages(locale ?? getPreviewLocale());

  if (toolName === 'browser_action') {
    return {
      surface: 'browser',
      tool: catalog.tool,
      action: catalog.action,
      ...buildBrowserSummary(action, args, messages),
      risk: catalog.risk,
      riskLabel: getCatalogRiskLabel(catalog, mode, messages),
      scope: catalog.scope,
      requiresManagedSession: catalog.requiresManagedSession,
      evidenceKind: catalog.evidenceKind,
      approvalKind: catalog.approvalKind,
      safeRecovery: catalog.safeRecovery,
      traceId,
      mode,
    };
  }

  const metadata = toolCall.result?.metadata || {};
  const computerMode = getComputerMode(args, metadata, mode);
  const summary = buildComputerSummary(action, args, metadata, computerMode, messages);
  const metadataTargetApp = asString(metadata.targetApp);
  return {
    surface: 'computer',
    tool: catalog.tool,
    action: catalog.action,
    ...summary,
    target: summary.target || metadataTargetApp,
    risk: catalog.risk,
    riskLabel: getCatalogRiskLabel(catalog, computerMode, messages, metadata),
    scope: catalog.scope,
    requiresManagedSession: catalog.requiresManagedSession,
    evidenceKind: catalog.evidenceKind,
    approvalKind: catalog.approvalKind,
    safeRecovery: catalog.safeRecovery,
    traceId,
    mode: computerMode,
  };
}

function basename(path: unknown): string | null {
  const value = asString(path);
  if (!value) return null;
  return value.split('/').filter(Boolean).pop() || value;
}

function countArray(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

function countNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseFoundCount(output: unknown): string | null {
  if (typeof output !== 'string') return null;
  const match = output.match(/Found\s+(\d+)\s+/i);
  if (match) return `${match[1]} items`;
  if (/No (?:visible )?(?:interactive )?elements found/i.test(output)) return '0 items';
  return null;
}

function joinResultSummary(preview: BrowserComputerActionPreview): string {
  return preview.target ? `${preview.summary} -> ${preview.target}` : preview.summary;
}

function formatComputerSurfaceStateSummary(surface: { ready?: unknown; mode?: unknown } | undefined): string | null {
  if (!surface) {
    return null;
  }

  const mode = asString(surface.mode) || 'unknown';
  if (mode === 'foreground_fallback') {
    return 'Computer Surface: foreground fallback · foreground required';
  }

  return `Computer Surface: ${surface.ready ? 'ready' : 'not ready'} · ${mode}`;
}

function formatAccountStateSummary(value: unknown, prefix: string): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const status = asString(value.status) || 'empty';
  const cookieCount = asNumber(value.cookieCount) ?? 0;
  const originCount = asNumber(value.originCount) ?? 0;
  const localStorageEntryCount = asNumber(value.localStorageEntryCount) ?? 0;
  const expiredCookieCount = asNumber(value.expiredCookieCount) ?? 0;
  return [
    `${prefix}: ${status}`,
    `${cookieCount} cookies`,
    `${originCount} origins`,
    `${localStorageEntryCount} localStorage`,
    expiredCookieCount > 0 ? `${expiredCookieCount} expired` : null,
  ].filter(Boolean).join(' · ');
}

function formatArtifactSummary(value: unknown, messages: Messages): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const kind = asString(value.kind) || 'artifact';
  const name = asString(value.name) || asString(value.artifactPath) || 'artifact';
  const size = asNumber(value.size);
  const sha256 = asString(value.sha256);
  return [
    kind === 'download' ? messages.downloadDone : kind === 'upload' ? messages.uploadSelected : 'Artifact',
    name,
    size !== null ? `${size} bytes` : null,
    sha256 ? `sha256 ${truncate(sha256, 15)}` : null,
  ].filter(Boolean).join(' · ');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function redactForTool(toolName: string, args: Record<string, unknown>, value: unknown): string | null {
  const redacted = redactBrowserComputerInputPayloadsInValue(toolName, args, value);
  if (typeof redacted === 'string' && redacted.trim()) {
    return redacted.trim();
  }
  return null;
}

function formatRecoveryOutcome(
  toolName: string,
  args: Record<string, unknown>,
  metadata: Record<string, unknown>,
  messages: Messages,
): string | null {
  const safeMetadata = sanitizeBrowserComputerMetadata(toolName, args, metadata) || {};
  const outcome = safeMetadata.browserComputerRecoveryActionOutcome;
  if (!isRecord(outcome)) {
    return null;
  }

  const lines: string[] = [];
  const title = redactForTool(toolName, args, outcome.title);
  if (title) {
    lines.push(title);
  }

  if (Array.isArray(outcome.evidence)) {
    for (const evidence of outcome.evidence) {
      const safeEvidence = redactForTool(toolName, args, evidence);
      if (safeEvidence) {
        lines.push(safeEvidence);
      }
    }
  }

  const retryHint = redactForTool(toolName, args, outcome.retryHint);
  if (retryHint) {
    lines.push(messages.retryHint(retryHint));
  }

  return lines.length > 0 ? lines.join('\n') : null;
}

function formatInputFailureDetail(
  toolName: string,
  args: Record<string, unknown>,
  preview: BrowserComputerActionPreview,
  error: unknown,
  messages: Messages,
): string | null {
  if (typeof error !== 'string') {
    return null;
  }
  const safeError = redactForTool(toolName, args, error) || error;
  const lower = error.toLowerCase();
  if (lower.includes('no element found') || lower.includes('element not found') || lower.includes('target element')) {
    return messages.elementNotFound(joinResultSummary(preview), safeError);
  }
  return null;
}

export function summarizeBrowserComputerActionResult(
  toolCall: Pick<ToolCall, 'name' | 'arguments' | 'result'>,
  locale?: Language,
): string | null {
  if (!toolCall.result) {
    return null;
  }

  const preview = buildBrowserComputerActionPreview(toolCall, locale);
  if (!preview) {
    return null;
  }

  const args = toolCall.arguments || {};
  const action = previewActionOf(args);
  const metadata = toolCall.result.metadata || {};

  if (!toolCall.result.success) {
    return isInputPayloadAction(action) ? `${joinResultSummary(preview)} failed` : null;
  }

  if (preview.tool === 'browser_action') {
    const messages = getBrowserComputerActionPreviewMessages(locale ?? getPreviewLocale());
    switch (action) {
      case 'screenshot': {
        const fileName = basename(metadata.path);
        return fileName ? messages.screenshotSavedAs(fileName) : messages.screenshotSaved;
      }
      case 'get_elements':
        return parseFoundCount(toolCall.result.output) || joinResultSummary(preview);
      case 'get_dom_snapshot': {
        const dom = metadata.domSnapshot as Record<string, unknown> | undefined;
        const headings = countArray(dom?.headings) ?? countNumber(dom?.headingCount);
        const interactive = countArray(dom?.interactiveElements)
          ?? countArray(dom?.interactive)
          ?? countNumber(dom?.interactiveCount);
        if (headings !== null || interactive !== null) {
          return messages.domSnapshotCounts(headings ?? 0, interactive ?? 0);
        }
        return messages.domSnapshotRead;
      }
      case 'get_a11y_snapshot':
        return messages.a11ySnapshotRead;
      case 'get_workbench_state':
        return messages.workbenchStateRead;
      case 'get_account_state':
        return formatAccountStateSummary(metadata.browserAccountState, messages.accountState) || messages.accountStateRead;
      case 'export_storage_state':
        return formatAccountStateSummary(metadata.browserAccountState, messages.storageStateExported) || joinResultSummary(preview);
      case 'import_storage_state':
        return formatAccountStateSummary(metadata.browserAccountState, messages.storageStateImported) || joinResultSummary(preview);
      case 'wait_for_download':
      case 'upload_file':
        return formatArtifactSummary(metadata.browserArtifact, messages) || joinResultSummary(preview);
      case 'get_content':
        return messages.contentRead;
      case 'get_logs':
        return messages.logsRead;
      default:
        return joinResultSummary(preview);
    }
  }

  switch (action) {
    case 'get_state': {
      const surface = metadata.computerSurface as { ready?: unknown; mode?: unknown } | undefined;
      return formatComputerSurfaceStateSummary(surface) || joinResultSummary(preview);
    }
    case 'observe': {
      const snapshot = metadata.computerSurfaceSnapshot as { appName?: unknown; windowTitle?: unknown; screenshotPath?: unknown } | undefined;
      if (!snapshot) return joinResultSummary(preview);
      const app = asString(snapshot.appName) || 'unknown';
      const windowTitle = asString(snapshot.windowTitle);
      const screenshot = basename(snapshot.screenshotPath);
      return [
        `Frontmost: ${windowTitle ? `${app} · ${truncate(windowTitle, 36)}` : app}`,
        screenshot ? `screenshot ${screenshot}` : null,
      ].filter(Boolean).join(' · ');
    }
    case 'get_ax_elements': {
      const elements = countArray(metadata.elements);
      return elements !== null ? `${elements} background AX elements` : parseFoundCount(toolCall.result.output) || joinResultSummary(preview);
    }
    case 'get_elements': {
      const elements = countArray(metadata.elements);
      return elements !== null ? `${elements} interactive elements` : parseFoundCount(toolCall.result.output) || joinResultSummary(preview);
    }
    default:
      return joinResultSummary(preview);
  }
}

function redactTextPreview(value: unknown): string {
  const text = typeof value === 'string' ? value : '';
  return text ? `[redacted ${text.length} chars]` : '[redacted text]';
}

function redactFormData(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return '[redacted form data]';
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([field, fieldValue]) => [
      field,
      redactTextPreview(fieldValue),
    ]),
  );
}

export function formatBrowserComputerActionArguments(
  toolName: string,
  args: Record<string, unknown>,
): string | null {
  if (!getBrowserComputerPreviewToolName(toolName)) {
    return null;
  }

  const action = previewActionOf(args);
  if (!isInputPayloadAction(action)) {
    return null;
  }

  const safeArgs = { ...args };
  if ('text' in safeArgs) {
    safeArgs.text = redactTextPreview(safeArgs.text);
  }
  if ('formData' in safeArgs) {
    safeArgs.formData = redactFormData(safeArgs.formData);
  }
  if ('secretRef' in safeArgs) {
    safeArgs.secretRef = '[secretRef]';
    safeArgs.secretScope = summarizeBrowserComputerSecretScope(args);
    delete safeArgs.domainScope;
    delete safeArgs.secretDomain;
    delete safeArgs.secretDomains;
    delete safeArgs.legacyGlobalSecret;
  }
  if ('uploadFilePath' in safeArgs) {
    safeArgs.uploadFilePath = basename(safeArgs.uploadFilePath);
  }
  if ('storageStatePath' in safeArgs) {
    safeArgs.storageStatePath = basename(safeArgs.storageStatePath);
  }

  return JSON.stringify(safeArgs, null, 2);
}

export function formatBrowserComputerActionResultDetails(
  toolCall: Pick<ToolCall, 'name' | 'arguments' | 'result'>,
  locale?: Language,
): string | null {
  const toolName = getBrowserComputerPreviewToolName(toolCall.name);
  if (!toolName) {
    return null;
  }

  const metadata = toolCall.result?.metadata || {};
  const args = toolCall.arguments || {};

  const messages = getBrowserComputerActionPreviewMessages(locale ?? getPreviewLocale());
  const recovery = formatRecoveryOutcome(toolName, args, metadata, messages);
  if (recovery) {
    return recovery;
  }

  const action = previewActionOf(args);
  if (!isInputPayloadAction(action)) {
    return null;
  }

  const preview = buildBrowserComputerActionPreview(toolCall, locale);
  if (preview && toolCall.result && !toolCall.result.success) {
    const failureDetail = formatInputFailureDetail(toolName, args, preview, toolCall.result.error, messages);
    if (failureDetail) {
      return failureDetail;
    }
  }

  return summarizeBrowserComputerActionResult(toolCall, locale);
}
