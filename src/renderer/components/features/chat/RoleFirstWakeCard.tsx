// ============================================================================
// RoleFirstWakeCard — 新专家第一次醒来的开场与建议
// 确认创建后出现在原确认卡位置，也出现在该专家主会话顶部，直到建议都消费完或先不用。
// 视觉范本 role-wake-prototype-v2.html 屏一/屏二（2026-11-05 owner 返修）：
// 用户刚在确认卡看过名字与职责——卡片不再有名册行，头像只留首字（名字进
// aria-label/title）；failed 先说「建好了能用」，再用次要色说哪里没成功，
// 原始错误只在开发者模式露出，普通用户走 classifyAgentError 映射文案。
// ============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { readPersistedExpertThread } from '@shared/contract/expertThread';
import type { RoleFirstWakeSnapshot } from '@shared/contract/roleAssets';
import { ROLE_FIRST_WAKE_THINKING_TIMER_MAX_AGE_MS } from '@shared/constants';
import { classifyAgentError } from '@shared/utils/agentErrorClassification';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { WAITING_ON_USER_LABELS } from '@shared/i18n/waitingOnUserLabels';
import type { PermissionResponse } from '@shared/contract/permission';
import { IPC_CHANNELS } from '@shared/ipc';
import { Button } from '../../primitives/Button';
import { useI18n } from '../../../hooks/useI18n';
import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';
import { interpolate } from '../../../i18n/interpolate';
import { consumeFirstWakeSuggestion, getFirstWake, listRoles, retryFirstWake, skipFirstWake } from '../../../services/rolesClient';
import ipcService from '../../../services/ipcService';
import { sessionAutomationClient } from '../../../services/sessionAutomationClient';
import { toast } from '../../../hooks/useToast';
import { classifyPermissionDelivery } from '../../PermissionDialog/permissionDelivery';
import { refreshParkedApprovals } from '../../../stores/parkedApprovalStore';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { goToExpertThread, prepareExpertThread } from '../../../utils/inviteExpert';
import { resolveAgentErrorCopy, WAKE_CARD_CHECK_ACCOUNT_CATEGORIES } from './AgentErrorCard';
import { MODEL_OVERRIDE_CHANGE_EVENT, OPEN_MODEL_SWITCHER_EVENT } from '../../StatusBar/ModelSwitcher';
import { hasCalendarSource } from './roleWakeSources';
import { RoleFirstWakeStateContext } from './roleFirstWakeStateContext';
import { RoleWakeProposalsCard } from './RoleWakeProposalsCard';
import { PendingThinkingLine } from './ThinkingDigestBanner';

const POLL_MS = 3000;

/**
 * 快照 startedAt 可用就用它（有限、不在未来、不老于上限）。
 * 否则用本轮挂载里第一次画出进行中的时刻，避免负值和把卡死的 running 计成很长。
 */
function thinkingSinceMs(startedAt: number | undefined, now: number, fallbackSinceMs: number): number {
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return fallbackSinceMs;
  if (startedAt > now) return fallbackSinceMs;
  if (now - startedAt > ROLE_FIRST_WAKE_THINKING_TIMER_MAX_AGE_MS) return fallbackSinceMs;
  return startedAt;
}

interface RoleFirstWakeCardProps {
  roleId: string;
  /** 包一层会话顶部的栏宽。确认卡原位不需要。 */
  framed?: boolean;
  /** 确认刚成功、快照还没回来时先显示进行中，避免空一拍。 */
  expectLive?: boolean;
  onDismissed?: () => void;
  onWakeStateChange?: (state: RoleFirstWakeSnapshot['state'] | undefined) => void;
}

function isActiveState(state: RoleFirstWakeSnapshot['state'] | undefined): boolean {
  return state === 'pending' || state === 'running';
}

export const RoleFirstWakeCard: React.FC<RoleFirstWakeCardProps> = (props) => (
  <RoleFirstWakeCardBody key={props.roleId} {...props} />
);

const RoleFirstWakeCardBody: React.FC<RoleFirstWakeCardProps> = ({
  roleId,
  framed = false,
  expectLive = false,
  onDismissed,
  onWakeStateChange,
}) => {
  const { t, language } = useI18n();
  const copy = t.roleFirstWake;
  const [snapshot, setSnapshot] = useState<RoleFirstWakeSnapshot | null | undefined>(undefined);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [pollEpoch, setPollEpoch] = useState(0);
  // 醒来会话（后台隐藏会话）停车等批准的那一条：用户只会看见这张卡，批准必须能在这里点。
  const [pendingApproval, setPendingApproval] = useState<{ id: string; tool: string } | null>(null);
  const developerMode = useAppStore((state) => state.developerMode);
  const onDismissedRef = useRef(onDismissed);
  onDismissedRef.current = onDismissed;
  // 本挂载、当前 roleId 第一次画出进行中的时刻。换专家就重记；不放模块级 Map，重载即丢。
  const runningFallbackSinceMs = useRef<{ roleId: string; sinceMs: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listRoles().then((entries) => {
      if (cancelled) return;
      const name = entries.find((entry) => entry.roleId === roleId)?.displayName?.trim();
      setDisplayName(name ? localizeBuiltinRole(roleId, { name }, language).name : roleId);
    }).catch(() => {
      if (!cancelled) setDisplayName(roleId);
    });
    return () => { cancelled = true; };
  }, [roleId, language]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      timer = setTimeout(() => { void tick(); }, POLL_MS);
    };

    const tick = async () => {
      try {
        const next = await getFirstWake(roleId);
        if (cancelled) return;
        setSnapshot(next);
        if (isActiveState(next?.state) && next?.sessionId) {
          try {
            const parked = await sessionAutomationClient.listParkedApprovals();
            if (cancelled) return;
            const row = (Array.isArray(parked) ? parked : []).find(
              (item) => item.sessionId === next.sessionId && item.status === 'pending',
            );
            setPendingApproval(row ? { id: row.id, tool: row.tool } : null);
          } catch {
            // 拉不到就保留上一拍：宁可不动，也不编出一条批准
          }
        } else {
          setPendingApproval(null);
        }
        if (isActiveState(next?.state)) schedule();
      } catch {
        if (!cancelled) schedule();
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
    // pollEpoch：点「重新查看」后从 failed 复位 pending，轮询要跟着重启
  }, [roleId, pollEpoch]);

  useEffect(() => {
    if (snapshot === null || snapshot?.state === 'skipped') onDismissedRef.current?.();
  }, [snapshot]);

  // Visibility stays true when a running wake turns into an introduction.
  useEffect(() => {
    onWakeStateChange?.(snapshot?.state);
  }, [onWakeStateChange, snapshot?.state]);

  const live = snapshot ?? (expectLive ? 'optimistic' : null);
  const visible = !dismissed && snapshot !== null && snapshot?.state !== 'skipped' && Boolean(live);

  // 空会话压空态（ChatView 据此不渲染「继续上次的会话」与起手卡）；卡不可见时还回去
  useEffect(() => {
    if (!visible) return undefined;
    useAppStore.getState().setFirstWakeCardRoleId(roleId);
    return () => { useAppStore.getState().setFirstWakeCardRoleId(null, roleId); };
  }, [visible, roleId]);

  // 「换个模型再看」打开选择器；用户真换了模型（override 事件）就自动重看一次。
  // 走 ref：handler 依赖 busy 等渲染期闭包，直接进 deps 会每渲染重挂监听。
  const handleRetryRef = useRef<() => void>(() => {});

  const hide = () => {
    setDismissed(true);
    onDismissedRef.current?.();
  };

  const handleSkip = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await skipFirstWake(roleId);
      hide();
    } catch {
      setBusy(false);
    }
  };

  const handleApproval = async (response: PermissionResponse) => {
    if (!pendingApproval || busy || !snapshot?.sessionId) return;
    setBusy(true);
    try {
      // 与 CronRunSessionStatusBar 同一条链路（先到先得）；已失效/没写进去都如实说。
      const result: unknown = await ipcService.invoke(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, pendingApproval.id, response, snapshot.sessionId,
      );
      const delivery = classifyPermissionDelivery(result);
      if (delivery === 'stale') toast.info(t.cronRunRecord.approvalStale);
      else if (delivery === 'retryable') toast.error(t.cronRunRecord.approvalFailed);
      else setPendingApproval(null);
    } catch {
      toast.error(t.cronRunRecord.approvalFailed);
    } finally {
      setBusy(false);
      // 立即重拉：批准多半已不在，别等下一拍轮询才变
      setPollEpoch((epoch) => epoch + 1);
      void refreshParkedApprovals();
    }
  };

  const handleSuggestion = async (title: string, prompt: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const open = await prepareExpertThread(roleId);
      if (!open) return;
      await consumeFirstWakeSuggestion(roleId, title);
      await open({ seed: prompt });
      setSnapshot(await getFirstWake(roleId));
    } catch {
      // 保留卡片时允许用户继续消费其它建议；错误也不锁死卡片。
    } finally {
      setBusy(false);
    }
  };

  // 「重新查看」：真实的 failed→pending 复位入队（roles IPC firstWakeRetry），
  // 本地先摆回 pending 态并重启轮询，避免等到下一个 3s 拍才动。
  const handleRetry = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await retryFirstWake(roleId);
      setSnapshot((prev) => (prev ? { ...prev, state: 'pending' } : { state: 'pending', sourcesMode: 'none', suggestions: [] }));
      setPollEpoch((epoch) => epoch + 1);
    } catch {
      // 宿主拒绝（已不 failed 等）不动本地态，下一拍轮询自然对齐
    } finally {
      setBusy(false);
    }
  };

  const openConnectors = () => {
    // connectors 不是 SettingsTab。普通用户的「连接器」在能力中心，openSettingsTab('mcp') 也会落到同一页。
    useAppStore.getState().openCapabilityHub('connectors');
  };

  const openThread = () => {
    void goToExpertThread(roleId);
  };

  handleRetryRef.current = () => { void handleRetry(); };

  useEffect(() => {
    if (snapshot?.state !== 'failed') return undefined;
    const handler = () => { handleRetryRef.current(); };
    window.addEventListener(MODEL_OVERRIDE_CHANGE_EVENT, handler);
    return () => window.removeEventListener(MODEL_OVERRIDE_CHANGE_EVENT, handler);
  }, [snapshot?.state]);

  if (!visible) return null;

  const state = snapshot?.state ?? 'pending';
  const sourcesMode = snapshot?.sourcesMode ?? 'none';
  const suggestions = sourcesMode === 'connected' ? (snapshot?.suggestions ?? []).slice(0, 3) : [];
  const intro = snapshot?.intro?.trim() ?? '';
  const showRunning = isActiveState(state) || live === 'optimistic';
  if (showRunning && runningFallbackSinceMs.current?.roleId !== roleId) {
    runningFallbackSinceMs.current = { roleId, sinceMs: Date.now() };
  }
  const sinceMs = thinkingSinceMs(
    snapshot?.startedAt,
    Date.now(),
    runningFallbackSinceMs.current?.sinceMs ?? Date.now(),
  );
  const showFailed = state === 'failed';
  const showNone = (state === 'completed' || showFailed) && sourcesMode === 'none';
  const showSuggestions = state === 'completed' && sourcesMode === 'connected';

  // failed 文案：普通用户只见短原因映射（roleFirstWake.reasons），generic 直接省略冒号和原因；原始错误仅开发者模式露出
  const failureReason = snapshot?.failureReason?.trim() ?? '';
  const failureCategory = (failureReason ? classifyAgentError({ message: failureReason })?.category : undefined) ?? 'generic';
  const scopeText = hasCalendarSource(snapshot?.sources) ? copy.scopeCalendar : copy.scopeData;
  const shortReason = (copy.reasons as Record<string, string | undefined>)[failureCategory];
  const fallbackReason = failureCategory === 'generic'
    ? undefined
    : resolveAgentErrorCopy(
      { category: failureCategory },
      t,
      language === 'zh' ? 'zh-CN' : 'en-US',
    ).title;
  const mappedReason = shortReason ?? fallbackReason;
  const failedLookLine = developerMode && failureReason
    ? failureReason
    : mappedReason
      ? interpolate(copy.failedLook, { scope: scopeText, reason: mappedReason })
      : interpolate(copy.failedLookGeneric, { scope: scopeText });
  // 出路按 category 分流（与 AgentErrorCard 同一套策略）：账号类给换模型+查账号，其余给重看
  const showAccountActions = WAKE_CARD_CHECK_ACCOUNT_CATEGORIES.has(failureCategory);

  const outlineButtonClass = 'rounded-lg border border-border-strong bg-void px-3 py-1.5 text-left text-sm font-normal text-text-secondary transition-colors hover:border-border-hover hover:bg-surface hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50';
  const skipButton = (
    <button
      type="button"
      disabled={busy}
      className="ml-auto rounded-md px-2 py-1 text-xs text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
      onClick={() => { void handleSkip(); }}
    >
      {copy.skip}
    </button>
  );

  // 视觉范本 role-wake-prototype-v2.html 屏一/屏二：醒来角色像普通一轮发言——28px
  // 首字头像（名字进 aria-label/title，屏上不再有名册行）、无填充面板；建议是一排
  // 安静的描边按钮，「先不用」淡在最右。颜色全走主题 token，亮暗（含高对比）都成立。
  // mt-2：composer 位与 transcript 底部渐隐区是零间距贴边（实测 scroller.bottom ==
  // card.top），渐隐的半透明残字会贴进卡面读成「文字透出来」；补 8px 呼吸位。
  const body = (
    <div
      className="mb-2 mt-2 grid grid-cols-[28px_minmax(0,1fr)] gap-x-3"
      data-testid="role-first-wake-card"
      data-state={state}
      data-sources-mode={sourcesMode}
    >
      <div
        role="img"
        aria-label={displayName ?? roleId}
        title={displayName ?? roleId}
        className="flex size-7 items-center justify-center rounded-full bg-badge-accent text-sm font-semibold text-badge-accent"
      >
        {displayName?.trim().charAt(0) || '·'}
      </div>
      <div className="col-start-2 min-w-0 pt-[3px]">
        {showRunning && (
          <div className="flex flex-wrap items-center gap-2">
            {pendingApproval ? (
              <>
                <span className="text-sm text-text-secondary" role="status" data-testid="role-first-wake-approval">
                  {WAITING_ON_USER_LABELS[language].approvalWithLabel.replace('{label}', () => toolUserLabel(pendingApproval.tool, language))}
                </span>
                <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => { void handleApproval('allow'); }} data-testid="role-first-wake-approve">
                  {copy.approvalAllow}
                </Button>
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { void handleApproval('deny'); }} data-testid="role-first-wake-deny">
                  {copy.approvalDeny}
                </Button>
              </>
            ) : (
              <PendingThinkingLine sinceMs={sinceMs} />
            )}
            {skipButton}
          </div>
        )}
        {showFailed && (
          <div className="space-y-0.5">
            <p className="text-base leading-relaxed text-text-primary">{copy.failedReady}</p>
            {sourcesMode !== 'none' && <p className="text-sm leading-relaxed text-text-secondary" data-testid="role-first-wake-reason">{failedLookLine}</p>}
          </div>
        )}
        {(showSuggestions || (showNone && !showFailed)) && (
          <p className="whitespace-pre-wrap text-base leading-relaxed text-text-primary" data-testid="role-first-wake-intro">
            {intro || copy.introFallback}
          </p>
        )}
        {showNone && <p className="mt-1 text-sm text-text-tertiary">{copy.connectHint}</p>}
        {!showRunning && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {showSuggestions && suggestions.map((suggestion) => (
              <button
                key={suggestion.prompt}
                type="button"
                disabled={busy}
                className={outlineButtonClass}
                onClick={() => { void handleSuggestion(suggestion.title, suggestion.prompt); }}
              >
                {suggestion.title}
              </button>
            ))}
            {showNone && (
              <Button type="button" variant="primary" size="sm" onClick={openConnectors}>{copy.connect}</Button>
            )}
            {!framed && (showNone || showFailed) && (
              <button
                type="button"
                className={outlineButtonClass}
                onClick={openThread}
              >
                {copy.goToThread}
              </button>
            )}
            {showFailed && showAccountActions && (
              <>
                <button
                  type="button"
                  className={outlineButtonClass}
                  onClick={() => { window.dispatchEvent(new CustomEvent(OPEN_MODEL_SWITCHER_EVENT)); }}
                >
                  {copy.switchModel}
                </button>
                <button
                  type="button"
                  className={outlineButtonClass}
                  onClick={() => { useAppStore.getState().openSettingsTab('model'); }}
                >
                  {copy.checkAccount}
                </button>
              </>
            )}
            {showFailed && sourcesMode !== 'none' && !showAccountActions && (
              <button
                type="button"
                disabled={busy}
                className={outlineButtonClass}
                onClick={() => { void handleRetry(); }}
              >
                {copy.retryLook}
              </button>
            )}
            {skipButton}
          </div>
        )}
      </div>
    </div>
  );

  if (!framed) return body;
  return (
    <div className="chat-col-pad mt-2">
      <div className="mx-auto w-full max-w-3xl">{body}</div>
    </div>
  );
};

/**
 * roleId 优先取 expertThread 标记；首次醒来会话没有该标记（写入会改变路由），
 * roleId 只在 origin.metadata（kind=cron, trigger=first_wake）里，重开会话时靠它找回卡片。
 * 导出共用：空会话欢迎页（NewSessionWelcome）靠同一判定认出「这条空会话属于哪位专家」，
 * 不另立第二份判据。
 */
export function resolveBannerRoleId(
  session: { metadata?: unknown; origin?: { kind?: string; metadata?: Record<string, unknown> } } | undefined,
): string | undefined {
  if (!session) return undefined;
  const fromThread = readPersistedExpertThread(session.metadata as never)?.roleId;
  if (fromThread) return fromThread;
  const origin = session.origin;
  if (origin?.kind !== 'cron' || origin.metadata?.trigger !== 'first_wake') return undefined;
  const roleId = origin.metadata.roleId;
  return typeof roleId === 'string' && roleId ? roleId : undefined;
}

/** 当前会话是某专家的主 thread 时，把同一张卡放在对话顶部。其他会话里正由某位专家作答时，只放它建议的新角色。 */
export const RoleFirstWakeThreadBanner: React.FC<{
  /** 空会话欢迎页已承接同一批 wake proposals 时，不在顶部重复渲染。 */
  suppressWakeProposals?: boolean;
}> = ({ suppressWakeProposals = false }) => {
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const currentSession = useSessionStore((state) => (
    state.sessions.find((session) => session.id === state.currentSessionId)
  ));
  const [wakeState, setWakeState] = useState<RoleFirstWakeSnapshot['state']>();
  const roleId = resolveBannerRoleId(currentSession);
  const speakingRoleId = useAppStore((state) => state.activeAgentId);
  if (!currentSessionId) return null;
  if (!roleId) {
    return speakingRoleId && !suppressWakeProposals
      ? <RoleWakeProposalsCard roleId={speakingRoleId} framed newRolesOnly /> : null;
  }
  return (
    <RoleFirstWakeStateContext.Provider value={wakeState}>
      <RoleFirstWakeCard roleId={roleId} framed onWakeStateChange={setWakeState} />
      {!suppressWakeProposals && <RoleWakeProposalsCard roleId={roleId} framed />}
    </RoleFirstWakeStateContext.Provider>
  );
};
