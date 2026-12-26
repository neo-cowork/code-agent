import type { RendererBundleActiveStatus, RendererBundleStatus } from '@shared/contract';
import { defaultLanguage, type Language } from '../i18n';
import { RENDERER_BUNDLE_ACTIVATION_COPY } from '../i18n/rendererUtilsCopy';

export interface RendererBundleReloadBlockInput {
  runningSessionCount: number;
  processingSessionCount: number;
  isProcessing: boolean;
  activeTaskCount?: number;
  backgroundSessionCount?: number;
  language?: Language;
}

export interface RendererBundleAutoReloadInput extends RendererBundleReloadBlockInput {
  status: RendererBundleStatus | null;
  loadedBundle: RendererBundleActiveStatus | null;
  focusedElement?: Element | null;
  documentHidden?: boolean;
  idleMs: number;
  minIdleMs: number;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

export function readLoadedRendererBundleStatus(): RendererBundleActiveStatus | null {
  if (typeof window === 'undefined') return null;
  const value = (window as unknown as {
    __CODE_AGENT_RENDERER_BUNDLE__?: RendererBundleActiveStatus | null;
  }).__CODE_AGENT_RENDERER_BUNDLE__;
  if (!value || typeof value !== 'object') return null;
  if (typeof value.version !== 'string' || typeof value.contentHash !== 'string') return null;
  return { version: value.version, contentHash: value.contentHash };
}

export function hasRendererBundlePendingActivation(
  status: RendererBundleStatus | null,
  loadedBundle: RendererBundleActiveStatus | null,
): boolean {
  if (!status) return false;
  const target = status.disabled ? null : status.activeBundle;
  return (
    (target?.version ?? null) !== (loadedBundle?.version ?? null) ||
    (target?.contentHash ?? null) !== (loadedBundle?.contentHash ?? null)
  );
}

export function getRendererBundleActivationText(
  status: RendererBundleStatus | null,
  loadedBundle: RendererBundleActiveStatus | null,
  language: Language = defaultLanguage,
): string | null {
  if (!hasRendererBundlePendingActivation(status, loadedBundle)) return null;
  const target = status?.disabled ? null : status?.activeBundle ?? null;
  const copy = RENDERER_BUNDLE_ACTIVATION_COPY[language];
  return target
    ? copy.activateVersion(target.version)
    : copy.revertBuiltIn;
}

/** 现在有几个会被「重载界面 / 安装更新」打断的任务（重载与安装共用的唯一判据）。 */
function countInterruptibleTasks(input: RendererBundleReloadBlockInput): number {
  const sessions = Math.max(input.runningSessionCount, input.processingSessionCount);
  const base = sessions + (input.backgroundSessionCount ?? 0) + (input.activeTaskCount ?? 0);
  return base === 0 && input.isProcessing ? 1 : base;
}

/**
 * 安装更新前的中断任务数；拿不到 / 查询失败返回 null（调用方按「有任务」处理）。
 * 后台任务以现查结果为准，本地 store 计数只负责会话与任务态。
 */
export async function resolveInstallInterruptedTaskCount(
  input: RendererBundleReloadBlockInput,
  fetchBackgroundTasks: () => Promise<unknown>,
): Promise<number | null> {
  try {
    const background = await fetchBackgroundTasks();
    if (!Array.isArray(background)) return null;
    const count = countInterruptibleTasks({ ...input, backgroundSessionCount: background.length });
    return Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}

export function getRendererBundleReloadBlockedReason(input: RendererBundleReloadBlockInput): string | null {
  if (countInterruptibleTasks(input) === 0) return null;
  const copy = RENDERER_BUNDLE_ACTIVATION_COPY[input.language ?? defaultLanguage];
  if (input.runningSessionCount > 0) {
    return copy.runningSessions(input.runningSessionCount);
  }
  if (input.backgroundSessionCount && input.backgroundSessionCount > 0) {
    return copy.runningBackground(input.backgroundSessionCount);
  }
  if (
    input.activeTaskCount && input.activeTaskCount > 0 ||
    input.processingSessionCount > 0 ||
    input.isProcessing
  ) {
    return copy.taskRunning;
  }
  return null;
}

export function isRendererBundleTextEntryElement(element: Element | null | undefined): boolean {
  if (!element) return false;
  const htmlElement = element as HTMLElement;
  if (htmlElement.isContentEditable) return true;
  const tagName = element.tagName.toLowerCase();
  if (tagName === 'textarea') return true;
  if (tagName !== 'input') return false;
  const type = ((element as HTMLInputElement).type || 'text').toLowerCase();
  return !NON_TEXT_INPUT_TYPES.has(type);
}

export function getRendererBundleAutoReloadBlockedReason(input: RendererBundleAutoReloadInput): string | null {
  if (!hasRendererBundlePendingActivation(input.status, input.loadedBundle)) {
    return 'no-pending-renderer-bundle';
  }
  const workBlockedReason = getRendererBundleReloadBlockedReason(input);
  if (workBlockedReason) return workBlockedReason;
  const copy = RENDERER_BUNDLE_ACTIVATION_COPY[input.language ?? defaultLanguage];
  if (input.documentHidden) {
    return copy.pageInactive;
  }
  if (isRendererBundleTextEntryElement(input.focusedElement)) {
    return copy.userTyping;
  }
  if (input.idleMs < input.minIdleMs) {
    return copy.waitingForIdle;
  }
  return null;
}

export function shouldAutoReloadRendererBundle(input: RendererBundleAutoReloadInput): boolean {
  return getRendererBundleAutoReloadBlockedReason(input) === null;
}
