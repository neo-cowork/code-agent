import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '@shared/constants';
import type { Task } from '@shared/contract/backgroundTask';
import type {
  SurfaceEvidenceCardV1,
  SurfaceExecutionEventV1,
  SurfaceOutputRefV1,
  SurfaceSessionControlActionV1,
  SurfaceTargetRefV1,
} from '@shared/contract/surfaceExecution';
import { redactSurfaceExecutionValue } from '@shared/utils/surfaceExecutionRedaction';
import { surfaceEventUserSummary, type RendererSurfaceSessionProjectionV1 } from '../../../utils/surfaceExecutionProjection';
import { browserComputerActionLabel } from '../../../utils/browserComputerActionPreview';
import { formatSurfaceExecutionCopy, type SurfaceExecutionTranslationsV1 } from '../../../i18n/surfaceExecution';
import { interpolatePlural } from '../../../i18n/interpolate';
import {
  LEGACY_SURFACE_ACTION_SUCCEEDED_TOKEN,
  surfaceDurationCopy,
} from '../../../i18n/workbenchSurfaceCopy';

const INTERNAL_ASSIGNMENT = /\b(?:selector|grantId|traceId|toolName|backendNodeId|tabRef|windowRef)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const CONTROL_ACTIONS: readonly SurfaceSessionControlActionV1[] = [
  'pause',
  'resume',
  'continue',
  'takeover',
  'stop',
  'end_session',
];

/** A browser that closed cleanly says nothing about its task. Only the task's own record may claim an outcome. */
export function endedBrowserLabel(task: Pick<Task, 'status' | 'failure'> | undefined, copy: SurfaceExecutionTranslationsV1): string {
  if (task?.status === 'completed') return copy.state.completed;
  if (task?.status === 'cancelled') return copy.timeline.status.cancelled;
  // A task waiting for the user to take over is stored as failed, but is still open.
  if (task?.status === 'failed' && task.failure?.reason !== BACKGROUND_TASK_BROWSER_TAKEOVER) return copy.terminal.unfinished;
  return copy.terminal.badge;
}

export function safeSurfaceText(value: unknown, fallback: string, maxLength = 180): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
    || (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) return fallback;
  const redacted = redactSurfaceExecutionValue(value);
  if (typeof redacted !== 'string') return fallback;
  const safe = redacted.replace(INTERNAL_ASSIGNMENT, '').replace(/\s{2,}/g, ' ').trim();
  if (!safe) return fallback;
  return safe.length > maxLength ? `${safe.slice(0, maxLength - 1)}…` : safe;
}

function browserDomain(origin: string | undefined): string | null {
  if (!origin) return null;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

export function surfaceTargetLabel(
  target: SurfaceTargetRefV1 | undefined,
  copy: SurfaceExecutionTranslationsV1,
): string {
  if (!target) return copy.target.unavailable;
  if (target.kind === 'browser') {
    const title = safeSurfaceText(target.title, '', 90);
    const domain = safeSurfaceText(browserDomain(target.origin), '', 100);
    return [title, domain].filter(Boolean).join(' · ') || copy.target.browser;
  }
  const appName = safeSurfaceText(target.appName, '', 60);
  const title = safeSurfaceText(target.title, '', 90);
  return [appName, title].filter((part, index, parts) => part && parts.indexOf(part) === index).join(' · ')
    || copy.target.computer;
}

export function surfaceSourceLabel(
  target: SurfaceTargetRefV1 | undefined,
  copy: SurfaceExecutionTranslationsV1,
): string | null {
  if (!target) return null;
  return surfaceTargetLabel(target, copy);
}

export function surfaceProviderKind(
  session: RendererSurfaceSessionProjectionV1,
): keyof SurfaceExecutionTranslationsV1['provider'] {
  const provider = session.session.provider.toLowerCase();
  if (provider.includes('relay')) return 'relay';
  if (session.session.surface === 'computer') return 'computer';
  if (provider.includes('managed') || provider.includes('playwright') || provider.includes('cdp')) {
    return 'managed';
  }
  return 'other';
}

export function surfaceProviderLabel(
  session: RendererSurfaceSessionProjectionV1,
  copy: SurfaceExecutionTranslationsV1,
): string {
  return copy.provider[surfaceProviderKind(session)];
}

export function surfaceIsolationLabel(
  session: RendererSurfaceSessionProjectionV1,
  copy: SurfaceExecutionTranslationsV1,
): string {
  const provider = session.session.provider.toLowerCase();
  if (provider.includes('relay')) return copy.isolation.relay;
  if (session.session.surface === 'computer') return copy.isolation.computer;
  if (provider.includes('managed') || provider.includes('playwright') || provider.includes('cdp')) {
    return copy.isolation.managed;
  }
  return copy.isolation.other;
}

export function latestSurfaceEvent(
  session: RendererSurfaceSessionProjectionV1,
): SurfaceExecutionEventV1 | undefined {
  return session.events[session.events.length - 1];
}

type SurfaceStock = SurfaceExecutionTranslationsV1['stock'];
type SurfaceLanguage = 'zh' | 'en';

// host 写死的系统句（SurfaceExecutionRuntime / surfaceComputerRuntimeHelpers / SurfaceProofService /
// shared 旧版结果投影 / SurfaceOperationCoordinator / Surface 产出登记 / cua 状态工具 / 检查点续跑 / Relay 观察）。事件与证据原样存，
// 只在这里按原句识别、换成本地化文案，所以已落库的旧事件同样生效。
// Map 而不是对象字面量：模型写的 userSummary 可能恰好是 constructor / toString 这类原型键。
const STOCK_EVENT_SUMMARIES = new Map<string, (stock: SurfaceStock) => string>([
  ['Prepared an isolated managed Browser Surface session', (stock) => stock.isolatedBrowserReady],
  ['Prepared a personal managed Browser Surface session', (stock) => stock.personalBrowserReady],
  ['Surface session ended and control was released', (stock) => stock.sessionEnded],
  ['Ending Surface session and releasing control', (stock) => stock.sessionEnding],
  ['Surface cleanup failed', (stock) => stock.cleanupFailed],
  ['Observed browser tab', (stock) => stock.observedTab],
  ['Observed the Computer target after input', (stock) => stock.observedAfterInput],
  ['Continued from a read-only Surface checkpoint; a fresh observation is required.', (stock) => stock.continuedFromCheckpoint],
  ['Computer input ownership acquired', (stock) => stock.inputLock.acquired],
  ['Computer input ownership refreshed', (stock) => stock.inputLock.refreshed],
  ['Computer input ownership is unavailable', (stock) => stock.inputLock.unavailable],
  ['Computer input ownership released', (stock) => stock.inputLock.released],
  ['Computer input ownership was already released', (stock) => stock.inputLock.alreadyReleased],
  ['Computer input ownership release was rejected', (stock) => stock.inputLock.releaseRejected],
  ['Recovered stale Computer input ownership', (stock) => stock.inputLock.recovered],
  ['Computer input ownership recovery failed', (stock) => stock.inputLock.recoveryFailed],
]);
const OBSERVED_APP_WINDOW = /^Observed (.+) window$/;
const OBSERVED_RELAY_TAB = /^Observed the Relay tab after \S+$/;
// shared 旧版结果投影写入的「电脑操作 list_roots 已执行 / 未完成」（host 存的是中文模板 + 动作 ID）。
const LEGACY_ACTION_SUMMARY = /^(?:电脑|浏览器)操作 (\S+) (已执行|未完成)$/;
const LEGACY_UNSUPPORTED_SUMMARY = /^Surface capability (\S+) is unsupported$/;
// SurfaceOperationCoordinator 的「act running / act succeeded」：只认与事件 operation.action 同名的整句。
const OPERATION_STATUS_SUMMARY = /^(\S+) (running|succeeded|failed|ambiguous|delivered_unverified)$/;
const PROOF_TITLE = /^(Browser|Computer) (\S+) proof$/;
const LEGACY_EVIDENCE_TITLE = /^Browser\/Computer evidence$/i;
const OUTPUT_INDEX_LABEL = /^Output (\d+)$/;
const STOCK_EVIDENCE_SUMMARIES = new Map<string, keyof SurfaceStock['evidenceSummary']>([
  ['Evidence was blocked by redaction policy; capture a clean replacement before verification.', 'blocked'],
  ['Outcome verified from the successor observation.', 'verified'],
  ['Verification failed. Re-observe the target and run the checklist again before retrying.', 'rejected'],
  ['Verification is inconclusive. Inspect the successor state before retrying; do not replay the mutation automatically.', 'inconclusive'],
  ['Evidence inspected; no outcome expectation was requested.', 'analyzed'],
  ['Evidence captured; inspect it before claiming the outcome.', 'captured'],
  ['No usable evidence was captured; observe the target before claiming the outcome.', 'missing'],
]);
const STOCK_CHECKLIST_LABELS = new Map<string, keyof SurfaceStock['checklist']>([
  ['Action delivery', 'delivery'],
  ['Expected outcome', 'verification'],
  ['Evidence redaction', 'redaction'],
]);
const STOCK_CHECKLIST_RETRY = 'Re-observe the target and run this check again before retrying.';

function computerAppName(target: SurfaceTargetRefV1 | undefined): string | undefined {
  return target?.kind === 'computer' ? target.appName : undefined;
}

function surfaceActionCopy(
  template: string,
  surface: SurfaceExecutionEventV1['surface'],
  action: string | undefined,
  language: SurfaceLanguage | undefined,
  targetApp: string | undefined,
): string {
  return formatSurfaceExecutionCopy(template, {
    action: browserComputerActionLabel(surface, action, language, targetApp),
  });
}

function stockSurfaceEventSummary(
  event: SurfaceExecutionEventV1,
  copy: SurfaceExecutionTranslationsV1,
  language: SurfaceLanguage | undefined,
): string | null {
  const summary = event.userSummary;
  const stock = STOCK_EVENT_SUMMARIES.get(summary);
  if (stock) return stock(copy.stock);
  const observed = OBSERVED_APP_WINDOW.exec(summary);
  if (observed && event.phase === 'observe') {
    return formatSurfaceExecutionCopy(copy.stock.observedWindow, { app: observed[1] });
  }
  if (OBSERVED_RELAY_TAB.test(summary) && event.phase === 'observe') return copy.stock.observedTab;
  const action = event.operation?.action;
  const targetApp = computerAppName(event.target);
  const legacy = LEGACY_ACTION_SUMMARY.exec(summary);
  if (legacy && (!action || action === legacy[1])) {
    const template = legacy[2] === LEGACY_SURFACE_ACTION_SUCCEEDED_TOKEN
      ? copy.stock.action.succeeded
      : copy.stock.action.failed;
    return surfaceActionCopy(template, event.surface, legacy[1], language, targetApp);
  }
  const unsupported = LEGACY_UNSUPPORTED_SUMMARY.exec(summary);
  if (unsupported && (!action || action === unsupported[1])) {
    // 未登记的动作不给名字：只用通用的「电脑操作 / 浏览器操作」。
    return surfaceActionCopy(copy.stock.action.unsupported, event.surface, undefined, language, targetApp);
  }
  const operation = OPERATION_STATUS_SUMMARY.exec(summary);
  if (operation && action === operation[1]) {
    const status = operation[2] as 'running' | 'succeeded' | 'failed' | 'ambiguous' | 'delivered_unverified';
    return surfaceActionCopy(copy.stock.action[status], event.surface, action, language, targetApp);
  }
  return null;
}

export function localizedSurfaceEventSummary(
  event: SurfaceExecutionEventV1 | undefined,
  copy: SurfaceExecutionTranslationsV1,
  maxLength = 220,
  language?: SurfaceLanguage,
): string {
  if (!event) return copy.fallback.stage;
  const stock = stockSurfaceEventSummary(event, copy, language);
  if (stock) return stock;
  if (
    event.userSummary.startsWith('Observed managed browser after ')
    || event.userSummary.startsWith('Refreshed a stale managed browser observation before ')
  ) {
    return copy.fallback.stage;
  }
  if (event.userSummary.startsWith('Browser login state could not be saved')) {
    return copy.resumeState.exportFailed;
  }
  if (event.userSummary.startsWith('Browser login state could not be restored')) {
    return copy.resumeState.importFailed;
  }
  if (event.userSummary === 'Waiting for human control') {
    return copy.takeover.description;
  }
  if (event.userSummary === 'Surface control takeover waiting') {
    return copy.takeover.waitingTitle;
  }
  if (event.userSummary === 'Surface control pause waiting') {
    return copy.controls.hint.pause;
  }
  if (
    event.userSummary === 'Surface control resume succeeded'
    || event.userSummary === 'Human takeover continue'
    || event.userSummary === 'Human takeover navigated'
  ) {
    return copy.controls.hint.resume;
  }
  if (
    event.userSummary === 'Surface control stop cancelled'
    || event.userSummary === 'Human takeover cancel'
    || event.userSummary === 'Human takeover timed_out'
  ) {
    return copy.controls.hint.stop;
  }
  if (event.userSummary === 'Surface control end_session succeeded') {
    return copy.controls.hint.end_session;
  }
  return safeSurfaceText(surfaceEventUserSummary(event), copy.fallback.stage, maxLength);
}

export function surfaceStageLabel(
  session: RendererSurfaceSessionProjectionV1,
  copy: SurfaceExecutionTranslationsV1,
  language?: SurfaceLanguage,
): string {
  return localizedSurfaceEventSummary(latestSurfaceEvent(session), copy, 180, language);
}

/** 证据卡标题：host 的「Computer list_roots proof」换成步骤行同一套动作名。 */
export function localizedSurfaceEvidenceTitle(
  evidence: SurfaceEvidenceCardV1,
  copy: SurfaceExecutionTranslationsV1,
  language?: SurfaceLanguage,
): string {
  const proof = PROOF_TITLE.exec(evidence.title);
  if (proof) {
    return browserComputerActionLabel(
      proof[1] === 'Browser' ? 'browser' : 'computer',
      proof[2],
      language,
      computerAppName(evidence.captureContext?.target),
    );
  }
  if (LEGACY_EVIDENCE_TITLE.test(evidence.title)) return copy.fallback.evidence;
  return safeSurfaceText(evidence.title, copy.fallback.evidence, 140);
}

export function localizedSurfaceEvidenceSummary(
  evidence: SurfaceEvidenceCardV1,
  copy: SurfaceExecutionTranslationsV1,
): string {
  const stock = evidence.summary ? STOCK_EVIDENCE_SUMMARIES.get(evidence.summary) : undefined;
  return stock ? copy.stock.evidenceSummary[stock] : safeSurfaceText(evidence.summary, '', 220);
}

export function localizedSurfaceChecklistText(
  item: SurfaceEvidenceCardV1['inspection']['checklist'][number],
  copy: SurfaceExecutionTranslationsV1,
): { label: string; finding: string } {
  const label = STOCK_CHECKLIST_LABELS.get(item.label);
  return {
    label: label ? copy.stock.checklist[label] : safeSurfaceText(item.label, copy.evidence.checklist, 120),
    finding: item.finding === STOCK_CHECKLIST_RETRY
      ? copy.stock.checklistRetry
      : safeSurfaceText(item.finding, '', 140),
  };
}

/** Surface 产出登记的兜底名「Output 1」按语言显示。 */
export function localizedSurfaceOutputLabel(
  output: SurfaceOutputRefV1,
  copy: SurfaceExecutionTranslationsV1,
): string {
  const index = OUTPUT_INDEX_LABEL.exec(output.label);
  return index
    ? formatSurfaceExecutionCopy(copy.stock.output, { index: index[1] })
    : safeSurfaceText(output.label, copy.fallback.output, 120);
}

export function surfaceControllerLabel(
  session: RendererSurfaceSessionProjectionV1,
  copy: SurfaceExecutionTranslationsV1,
): string {
  if (!session.writable || session.source === 'compat') return copy.controller.archive;
  if (session.session.state === 'waiting_human') return copy.controller.human;
  return copy.controller.agent;
}

export function surfaceControlActions(
  session: RendererSurfaceSessionProjectionV1,
): SurfaceSessionControlActionV1[] {
  if (session.source === 'compat') return [];
  if (!session.writable) {
    return session.source === 'persisted' && session.availableControls.includes('continue')
      ? ['continue']
      : [];
  }
  return session.availableControls.filter((value): value is SurfaceSessionControlActionV1 => (
    CONTROL_ACTIONS.includes(value as SurfaceSessionControlActionV1)
  ));
}

export function surfaceNeedsTakeover(session: RendererSurfaceSessionProjectionV1): boolean {
  if (session.session.state === 'waiting_human') return true;
  const event = latestSurfaceEvent(session);
  return event?.phase === 'human' && (event.status === 'waiting' || event.status === 'running');
}

export function surfaceNeedsRecovery(session: RendererSurfaceSessionProjectionV1): boolean {
  if (session.session.state === 'failed') return true;
  const event = latestSurfaceEvent(session);
  return event?.phase === 'recover' && event.status !== 'succeeded';
}

/**
 * B1-R·R3 行内投影二分的「需要用户此刻动手」侧：等待授权 / 等待接管 /
 * 失败恢复。判定只用投影里现成的状态位与事件相位，不新造状态机。
 */
export function surfaceNeedsInteraction(session: RendererSurfaceSessionProjectionV1): boolean {
  return session.session.state === 'waiting_permission'
    || surfaceNeedsTakeover(session)
    || surfaceNeedsRecovery(session);
}

/** 紧凑状态条的目标文案：浏览器会话取域名（脱敏后），取不到返回 null 由调用方兜底。 */
export function surfaceTargetDomain(target: SurfaceTargetRefV1 | undefined): string | null {
  if (target?.kind !== 'browser') return null;
  return safeSurfaceText(browserDomain(target.origin), '', 100) || null;
}

export function hasVerifiedInspection(evidence: SurfaceEvidenceCardV1): boolean {
  return evidence.inspection.analysisState === 'analyzed'
    && Boolean(evidence.inspection.inspectedBy)
    && typeof evidence.inspection.inspectedAt === 'number';
}

export function formatSurfaceDuration(durationMs: number, language: 'zh' | 'en'): string {
  const copy = surfaceDurationCopy[language];
  const seconds = Math.max(0, Math.floor(durationMs / 1_000));
  if (seconds < 60) return interpolatePlural(copy.seconds, seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return interpolatePlural(copy.minutes, minutes);
  const hours = Math.floor(minutes / 60);
  return `${interpolatePlural(copy.hours, hours)} ${interpolatePlural(copy.minutes, minutes % 60)}`;
}

export function formatSurfaceRelativeTime(
  timestamp: number,
  now: number,
  copy: SurfaceExecutionTranslationsV1,
): string {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  if (minutes < 1) return copy.timing.justNow;
  if (minutes < 60) return interpolatePlural(copy.timing.minutes, minutes);
  return interpolatePlural(copy.timing.hours, Math.floor(minutes / 60));
}

export function formatSurfaceTimestamp(timestamp: number, language: 'zh' | 'en'): string {
  if (!Number.isFinite(timestamp)) return '';
  return new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(timestamp));
}
