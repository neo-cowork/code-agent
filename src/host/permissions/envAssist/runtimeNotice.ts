// ============================================================================
// Runtime the task needs is missing（ADR-090 §3 row 7 — N-ENV-ASSIST-S5-RUNTIME）
//
// Neo 自己装运行时（今天只有 LibreOffice）时聊天里的那一张卡：一个 (run, 目标) 一张、原地更新——
//   fixing + 百分比 → resolved；装失败 → needs_user，只留一个「重试安装」按钮（recheck）。
//   只有「下载源都不通」这一种失败会自己重试：按固定间隔只读探测下载源，通了就走与按钮同一条重试路径（卡说的「连上网后我会重试」）。
// 安装状态（getLibreOfficeState）是唯一事实源：卡上的相位和百分比都从它读出来，这里不弹任何系统框。
// 进度发布器独立于 env-resume 等待者：停不了车的 run（子代理、非持久宿主）同样要看得到进度。
// ============================================================================

import type { Message } from '../../../shared/contract';
import type { EnvAssistNotice } from '../../../shared/contract/envAssist';
import { ENV_RESUME_RUNTIME_STALL_MS, ENV_RUNTIME_OFFLINE_RECHECK_INTERVAL_MS, ENV_RUNTIME_PROGRESS_INTERVAL_MS } from '../../../shared/constants/envResume';
import { peekEnvBlockedNote } from '../../agent/runtime/envBlockedNotes';
import { emitExternalAgentEvent } from '../../services/agentEngine/agentEngineEventSink';
import { getSessionManager } from '../../services/infra/sessionManager';
import { createLogger } from '../../services/infra/logger';
import { ensureLibreOffice, libreOfficeSourcesReachable } from '../../runtime/libreOffice/ensure';
import { getLibreOfficeState } from '../../runtime/libreOffice/state';
import type { LibreOfficeState } from '../../runtime/libreOffice/types';
import { armEnvResumeOnSessionReturn, type EnvResumeProbe } from '../../runtime/envResumeWaiter';
import { getApplicationRunRegistry } from '../../app/applicationRunRegistry';
import { queueNoticeWrite } from './noticeWriteQueue';

const RUNTIME_TARGET = 'libreoffice';
const RUNTIME_CODES = /^LIBREOFFICE_RUNTIME_/;
const logger = createLogger('EnvRuntimeNotice');

/** The blocker behind a failed tool result when it is a runtime Neo installs: the run's park note, or the shell hook's code. */
export function runtimeBlockerFor(input: {
  toolName: string; result: { success?: boolean; metadata?: unknown }; runId?: string; parkedToolCallId?: string;
}): { target: string } | null {
  if (input.parkedToolCallId) {
    const note = peekEnvBlockedNote(input.runId);
    if (note?.class === 'runtime_missing') return { target: note.target };
  }
  if (input.toolName !== 'Bash' || input.result.success !== false) return null;
  const code = (input.result.metadata as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && RUNTIME_CODES.test(code) ? { target: RUNTIME_TARGET } : null;
}

export function isRuntimeNotice(notice: EnvAssistNotice): boolean {
  return notice.class === 'runtime_missing';
}

/** The card as the install state says it is right now. Pure: the caller decides whether to store it. */
export function runtimeNoticeFor(input: {
  sessionId: string; runId: string; target: string; parkedToolCallId?: string; now?: number; state?: LibreOfficeState;
}): EnvAssistNotice {
  const state = input.state ?? getLibreOfficeState();
  const base = {
    id: `${input.runId}|runtime_missing|${input.target}`,
    sessionId: input.sessionId, runId: input.runId, class: 'runtime_missing' as const,
    target: { id: input.target, labelKey: `env.target.${input.target}` },
    resume: { mode: 'auto' as const }, updatedAt: input.now ?? Date.now(),
    ...(input.parkedToolCallId ? { parkedToolCallId: input.parkedToolCallId } : {}),
  };
  if (state.phase === 'installed') return { ...base, phase: 'resolved', sentenceKey: `env.sentence.${input.target}Ready`, doneKey: `env.done.${input.target}` };
  if (state.phase === 'failed') {
    const offline = state.error?.code === 'LIBREOFFICE_RUNTIME_OFFLINE';
    return {
      ...base, phase: 'needs_user', sentenceKey: `env.sentence.${input.target}${offline ? 'Offline' : 'Failed'}`,
      action: { kind: 'recheck', labelKey: `env.retry.${input.target}` },
    };
  }
  if (state.phase === 'unsupported') return { ...base, phase: 'unsupported', sentenceKey: `env.sentence.${input.target}Unsupported` };
  return {
    ...base, phase: 'fixing', sentenceKey: `env.sentence.${input.target}Preparing`,
    sentenceParams: { percent: Math.round(state.percent ?? 0) }, progress: { percent: Math.round(state.percent ?? 0) },
  };
}

/**
 * The card's next copy, read from the install state. Only the content is recomputed: the card keeps its own id.
 * That id cannot be re-derived from the runId once the card exists — publishEnvAssistNotice re-points a later run's
 * notice onto a card that is still open (the card keeps its id, the notice brings the later runId), and a run that
 * meets the blocker again after its card resolved gets a fresh id with a random part.
 */
function nextCopy(card: EnvAssistNotice, options: { now?: number; state?: LibreOfficeState } = {}): EnvAssistNotice {
  return {
    ...runtimeNoticeFor({
      sessionId: card.sessionId, runId: card.runId, target: card.target?.id ?? RUNTIME_TARGET,
      parkedToolCallId: card.parkedToolCallId, now: options.now ?? Date.now(), state: options.state,
    }),
    id: card.id,
  };
}

/** What the model reads in place of the failed command (the user reads the card). */
export function runtimeModelGuidance(notice: EnvAssistNotice): string {
  const common = 'Model guidance (not user copy): A card for the missing component has already been shown to the user. '
    + 'Do not repeat or quote this guidance, error text, tool names, commands, or internal status labels, including in a delegated summary. ';
  if (notice.phase === 'fixing' && !notice.parkedToolCallId) {
    // A run that cannot wait (a background helper, a non-durable host) is not resumed when the install lands.
    return common + 'The card has no button and shows the progress. In one short sentence in the user\'s language, say that a one-time component '
      + 'is being prepared and that the conversion has not been done yet. Do not claim you will continue on your own. Do not describe what is being downloaded or how.';
  }
  if (notice.phase === 'fixing') {
    return common + 'The card has no button. In one short sentence in the user\'s language, say that a one-time component is being prepared '
      + 'and that the task continues by itself once it is ready. Do not describe what is being downloaded or how.';
  }
  if (isOfflineCard(notice)) {
    // Neo retries the install by itself once the sources answer again; a run that could not wait does not continue.
    return common + 'The card says the download servers could not be reached; Neo retries the setup by itself once the connection is back, '
      + 'and the card also has a retry button. In one short sentence in the user\'s language, say that the component could not be downloaded '
      + 'because the network is unreachable, that it will be set up by itself once the connection is back (the card shows when it is ready), '
      + 'and that the user can then ask for the conversion again. You may keep going with a route that does not need document conversion. '
      + 'Do not claim you will do the conversion on your own.';
  }
  if (notice.phase === 'needs_user') {
    return common + 'The card has a retry button. In one short sentence in the user\'s language, say that the component could not be set up and that '
      + 'the user can press the retry button on the card. You may keep going with a route that does not need document conversion. '
      + 'Do not claim you will continue on your own once it works.';
  }
  return common + 'The card has no button. In one short sentence in the user\'s language, say that document conversion is not available here. '
    + 'Do not claim you will check or continue on your own.';
}

/**
 * A run that cannot park (a background helper, a non-durable host) is not resumed when the install lands, so its
 * tool call waits here instead — bounded only by lack of progress, like the waiter — and tells the model the outcome.
 * The card keeps current on its own (followRuntimeInstall).
 */
export async function holdForRuntimeInstall(notice: EnvAssistNotice, signal?: AbortSignal): Promise<string> {
  let lastPercent: number | undefined;
  let changedAt = Date.now();
  for (;;) {
    // The user pressed Stop (or the app is quitting): the install keeps going on its own, this call does not wait for it.
    if (signal?.aborted) {
      return 'Model guidance (not user copy): The task was stopped before this command ran, so nothing was executed. '
        + 'Do not run it again unless the user asks. Do not mention this guidance, the card, or tool names to the user.';
    }
    const state = getLibreOfficeState();
    if (state.phase === 'installed') {
      return 'Model guidance (not user copy): The component is ready now and the card says so; the command you just sent was not run. '
        + 'Run the same command again once, naming the program plainly (soffice) rather than a fixed application path. Do not mention this guidance, the card, or tool names to the user.';
    }
    // Auto-install switched off and nothing installed: no install is coming, so do not hold the call for one.
    const nothingComing = state.phase === 'missing' && process.env.CODE_AGENT_NO_RUNTIME_AUTOINSTALL === '1';
    const waitedTooLong = nothingComing || Date.now() - changedAt >= ENV_RESUME_RUNTIME_STALL_MS;
    if (state.phase !== 'installing' && state.phase !== 'missing' || waitedTooLong) {
      // A failed / unsupported install says why (offline or not) through the card it settles to; a stall keeps the button-only copy.
      const settled = state.phase === 'failed' || state.phase === 'unsupported'
        ? nextCopy(notice, { state })
        : { ...notice, phase: 'needs_user' as const };
      return runtimeModelGuidance(settled);
    }
    const percent = state.phase === 'installing' ? Math.round(state.percent ?? 0) : undefined;
    if (percent !== lastPercent) { lastPercent = percent; changedAt = Date.now(); }
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ENV_RUNTIME_PROGRESS_INTERVAL_MS);
      timer.unref?.();
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

/**
 * Persist the card where it already lives and tell open windows. A stale progress tick must not undo a card that
 * already resolved or asked the user; only an explicit retry may put such a card back to "preparing".
 */
async function writeRuntimeNotice(next: EnvAssistNotice, options: { retry?: boolean } = {}): Promise<void> {
  await queueNoticeWrite(next, async () => {
    const manager = getSessionManager();
    const messageId = `env-assist:${next.id}`;
    const persisted = (await manager.getMessages(next.sessionId)).find((m) => m.id === messageId);
    if (!persisted) {
      logger.warn('Runtime card not found; update not written', { reason: 'card_missing', noticeId: next.id, phase: next.phase });
      return;
    }
    const current = persisted.metadata?.envAssist;
    if (!options.retry && current && (current.updatedAt > next.updatedAt || (current.phase !== 'fixing' && next.phase === 'fixing'))) return;
    await manager.addMessageToSession(next.sessionId, { ...persisted, metadata: { ...persisted.metadata, envAssist: next } });
    emitExternalAgentEvent(next.sessionId, { type: 'env_assist_notice', data: next });
  });
  watchOfflineRuntimeCard(next);
}

interface Follower { notice: EnvAssistNotice; changedAt: number; writes: { failed: boolean } }
const followers = new Map<string, Follower>();
let tick: ReturnType<typeof setTimeout> | undefined;
let stallTimer: ReturnType<typeof setTimeout> | undefined;
let kickRequested = false;
let publishing = false;

function kickInstall(reason: string): void {
  if (process.env.CODE_AGENT_NO_RUNTIME_AUTOINSTALL === '1') return;
  logger.info('LibreOffice install (re)started', { reason });
  void ensureLibreOffice().then(
    (result) => { if (!result.ok) logger.warn('LibreOffice install failed', { reason: 'install_failed', code: result.error.code }); },
    (error: unknown) => { logger.warn('LibreOffice install threw', { reason: 'install_threw', error: error instanceof Error ? error.message : String(error) }); },
  );
}

async function writeBackgroundNotice(follower: Follower, next: EnvAssistNotice): Promise<boolean> {
  try {
    await writeRuntimeNotice(next);
    follower.writes.failed = false;
    return true;
  } catch (error) {
    if (!follower.writes.failed) {
      logger.warn('Runtime card write failed', {
        reason: 'write_failed', noticeId: next.id, phase: next.phase,
        error: error instanceof Error ? error.message : String(error),
      });
      follower.writes.failed = true;
    }
    return false;
  }
}

function timerFailed(error: unknown): void {
  logger.warn('Runtime card timer failed', { reason: 'timer_failed', error: error instanceof Error ? error.message : String(error) });
}

/** No progress for the whole stall window: say so and hand the user the one button (same rule as the waiter). */
async function stallOut(): Promise<void> {
  const waiting = [...followers.values()].filter((follower) => follower.notice.phase === 'fixing');
  followers.clear();
  for (const follower of waiting) {
    const { notice, changedAt } = follower;
    const target = notice.target?.id ?? RUNTIME_TARGET;
    logger.warn('LibreOffice install made no progress; asking the user', { noticeId: notice.id, stallMs: ENV_RESUME_RUNTIME_STALL_MS, since: changedAt });
    await writeBackgroundNotice(follower, {
      ...notice, phase: 'needs_user', sentenceKey: `env.sentence.${target}Stalled`, action: { kind: 'recheck', labelKey: `env.retry.${target}` },
      progress: undefined, sentenceParams: undefined, updatedAt: Date.now(),
    });
  }
}

/** The stall window starts over on every progress change, exactly like the waiter's. */
function rearmStall(): void {
  if (stallTimer) clearTimeout(stallTimer);
  stallTimer = setTimeout(() => { stallTimer = undefined; void stallOut().catch(timerFailed); }, ENV_RESUME_RUNTIME_STALL_MS);
  stallTimer.unref?.();
}

async function publishTick(): Promise<void> {
  tick = undefined;
  if (publishing) return;
  publishing = true;
  try {
    const state = getLibreOfficeState();
    const now = Date.now();
    // An install that died with its process (kill -9 mid-download): a card still waiting is the user asking for it again.
    if (state.phase === 'missing' && !kickRequested) { kickRequested = true; kickInstall('card_still_waiting'); }
    for (const [id, follower] of [...followers]) {
      if (followers.get(id) !== follower) continue;
      const { notice } = follower;
      const next = nextCopy(notice, { now, state });
      if (next.phase === 'fixing' && next.progress?.percent === notice.progress?.percent) continue;
      // Keep the last saved copy and the existing stall deadline on failure.
      if (!await writeBackgroundNotice(follower, next) || followers.get(id) !== follower) continue;
      if (next.phase !== 'fixing') {
        followers.delete(id);
      } else {
        followers.set(id, { notice: next, changedAt: now, writes: follower.writes });
        rearmStall();
      }
    }
  } finally { publishing = false; }
  if (followers.size > 0) scheduleTick();
  else {
    kickRequested = false;
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = undefined; }
  }
}

function scheduleTick(): void {
  tick = setTimeout(() => { void publishTick().catch(timerFailed); }, ENV_RUNTIME_PROGRESS_INTERVAL_MS);
  tick.unref?.();
}

/** Keep a "preparing" card current while the install runs. Idempotent per card. */
export function followRuntimeInstall(notice: EnvAssistNotice): void {
  if (notice.phase !== 'fixing') return;
  // A re-follow can replace the card while its previous write is still pending.
  const previous = followers.get(notice.id);
  followers.set(notice.id, { notice, changedAt: Date.now(), writes: previous?.writes ?? { failed: false } });
  if (!stallTimer) rearmStall();
  if (tick === undefined && !publishing) {
    scheduleTick();
  }
}

/** The one failure Neo retries by itself: both download sources were unreachable. Checksum / other failures and a stall keep the button only. */
function isOfflineCard(notice: EnvAssistNotice | undefined): boolean {
  return notice?.class === 'runtime_missing' && notice.phase === 'needs_user'
    && notice.sentenceKey === `env.sentence.${notice.target?.id ?? RUNTIME_TARGET}Offline`;
}

const offlineCards = new Map<string, EnvAssistNotice>();
let offlineTimer: ReturnType<typeof setTimeout> | undefined;
let offlineCheck: Promise<void> | undefined;

function armOfflineRecheck(): void {
  if (offlineTimer !== undefined || offlineCards.size === 0) return;
  offlineTimer = setTimeout(() => { offlineTimer = undefined; void recheckOffline('interval'); }, ENV_RUNTIME_OFFLINE_RECHECK_INTERVAL_MS);
  offlineTimer.unref?.();
}

/** An "offline" card is kept in mind: the sources are re-probed on a bounded interval and the install retried once one answers. */
export function watchOfflineRuntimeCard(notice: EnvAssistNotice): void {
  if (!isOfflineCard(notice)) return;
  offlineCards.set(notice.id, notice);
  armOfflineRecheck();
}

async function persistedCard(notice: EnvAssistNotice): Promise<EnvAssistNotice | undefined> {
  const messages = await getSessionManager().getMessages(notice.sessionId);
  return messages.find((message: Message) => message.id === `env-assist:${notice.id}`)?.metadata?.envAssist;
}

/**
 * One read-only probe of the download sources at a time. When one answers, every card that still says "offline" takes
 * the same path as its retry button, and a parked run's waiter (stopped when the install failed) is armed again so the
 * run continues once the install lands. A card that no longer says "offline" (clicked, resolved, gone) is dropped.
 */
function recheckOffline(reason: string): Promise<void> {
  offlineCheck ??= (async () => {
    try {
      const watched: EnvAssistNotice[] = [];
      for (const [id, notice] of [...offlineCards]) {
        const current = await persistedCard(notice);
        if (current && isOfflineCard(current)) watched.push(current);
        else offlineCards.delete(id);
      }
      if (watched.length === 0 || process.env.CODE_AGENT_NO_RUNTIME_AUTOINSTALL === '1') return;
      const state = getLibreOfficeState();
      // An install already running or done (another card's button) only needs these cards brought along; otherwise ask the sources.
      const otherwiseUnderway = state.phase === 'installing' || state.phase === 'installed';
      const offlineOrForgotten = state.phase === 'missing' || (state.phase === 'failed' && state.error?.code === 'LIBREOFFICE_RUNTIME_OFFLINE');
      if (!otherwiseUnderway && !(offlineOrForgotten && await libreOfficeSourcesReachable())) return;
      for (const notice of watched) {
        logger.info('LibreOffice download sources answer again; retrying the install', { reason, noticeId: notice.id });
        await retryRuntimeInstall(notice, 'back_online');
        armEnvResumeOnSessionReturn(notice.sessionId, getApplicationRunRegistry(), 'env_assist_runtime_back_online');
      }
    } catch (error) {
      logger.warn('Offline runtime card recheck failed', { reason: 'recheck_failed', error: error instanceof Error ? error.message : String(error) });
    } finally {
      offlineCheck = undefined;
      armOfflineRecheck();
    }
  })();
  return offlineCheck;
}

/** The card's "Retry install" click: start the install again, put the card back to "preparing", follow it. */
export async function retryRuntimeInstall(notice: EnvAssistNotice, reason = 'retry_clicked'): Promise<EnvAssistNotice> {
  offlineCards.delete(notice.id);
  kickRequested = true;
  kickInstall(reason);
  // The new attempt registers before ensureLibreOffice returns, so the card reads "preparing" again at once.
  const next = nextCopy(notice);
  await writeRuntimeNotice(next, { retry: true });
  followRuntimeInstall(next);
  return next;
}

/**
 * Passive read for the env-resume waiter. An install that died with the process is started again (single flight);
 * the parked run's card is followed again so it keeps showing progress after a restart.
 * On terminal states (installed / failed / unsupported), sync the card first so the user sees "ready" / "retry"
 * before the resumed turn starts or the waiter exits (no race with the 1 s progress ticker).
 */
export function libreOfficeResumeProbe(scope?: { runId: string; sessionId: string }): EnvResumeProbe {
  let refollowed = false;
  return async () => {
    const state = getLibreOfficeState();
    if (state.phase === 'installed') {
      if (scope) await syncScopeNotice(scope, state);
      return 'green';
    }
    if (state.phase === 'unsupported') {
      if (scope) await syncScopeNotice(scope, state);
      return 'unavailable';
    }
    if (state.phase === 'failed') {
      if (scope) await syncScopeNotice(scope, state);
      return 'failed';
    }
    if (!refollowed) {
      refollowed = true;
      if (state.phase === 'missing') { kickRequested = true; kickInstall('resume_probe'); }
      if (scope) void refollow(scope);
    }
    return { status: 'red', progress: state.phase === 'installing' ? Math.round(state.percent ?? 0) : undefined };
  };
}

/**
 * The card a parked run's install shows on: the run's own card, else the session's card that is still preparing.
 * A later run that met the same install while the card was open took the card over (publishEnvAssistNotice re-points
 * it and the card then carries that later runId), and every runtime card shows the same, process-wide install.
 */
function scopeCard(messages: Message[], scope: { runId: string; sessionId: string }): EnvAssistNotice | undefined {
  const runtimeCards = messages.map((message) => message.metadata?.envAssist).filter((card): card is EnvAssistNotice => card?.class === 'runtime_missing');
  return runtimeCards.findLast((card) => card.runId === scope.runId) ?? runtimeCards.findLast((card) => card.phase === 'fixing');
}

async function syncScopeNotice(scope: { runId: string; sessionId: string }, state: LibreOfficeState): Promise<void> {
  try {
    const notice = scopeCard(await getSessionManager().getMessages(scope.sessionId), scope);
    if (notice?.phase !== 'fixing') return;
    followers.delete(notice.id);
    const next = nextCopy(notice, { state });
    if (next.phase !== 'fixing') await writeRuntimeNotice(next);
  } catch (error) {
    logger.warn('Runtime card terminal sync failed', { runId: scope.runId, error: error instanceof Error ? error.message : String(error) });
  }
}

async function refollow(scope: { runId: string; sessionId: string }): Promise<void> {
  try {
    const notice = scopeCard(await getSessionManager().getMessages(scope.sessionId), scope);
    if (!notice) { logger.warn('Runtime card not found for a parked run', { reason: 'no_notice', runId: scope.runId }); return; }
    if (notice.phase !== 'fixing') { logger.info('Runtime card is not waiting any more', { reason: 'phase_' + notice.phase, noticeId: notice.id }); return; }
    followRuntimeInstall(notice);
  } catch (error) {
    logger.warn('Runtime card could not be followed again', { reason: 'read_failed', error: error instanceof Error ? error.message : String(error) });
  }
}

/** A card re-mounted (page reload) asks for its current copy; passively sync and re-follow a card that still says "preparing". */
export async function recheckRuntimeNotice(notice: EnvAssistNotice): Promise<EnvAssistNotice> {
  // An "offline" card asks right away (the window came back online / into focus); the probe is read-only and runs on its own.
  if (isOfflineCard(notice)) { watchOfflineRuntimeCard(notice); void recheckOffline('card_recheck'); return notice; }
  if (notice.phase !== 'fixing') return notice;
  const next = nextCopy(notice);
  if (next.phase !== notice.phase || next.progress?.percent !== notice.progress?.percent) {
    await writeRuntimeNotice(next);
  }
  if (next.phase === 'fixing') followRuntimeInstall(next);
  return next;
}
