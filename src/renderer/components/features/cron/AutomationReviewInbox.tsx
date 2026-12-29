import { ApprovalTechnicalDetails } from '../../PermissionDialog/ApprovalTechnicalDetails';
import { getDisplaySessionTitle } from '../../../utils/sessionPresentation';
// ============================================================================
// AutomationReviewInbox —— 自动化页首的「待过目」收件箱（三件套 A4，独立卡片区）。
// 数据源 = sessionAutomation 记录（status=pending_review 或 config.pendingReview）
// + 停车审批（parked approvals）；查看结果跳结果会话，已过目清标记。
// 待过目按紧急档位三档分组（N-CRON-INBOX-URGENCY-TIER）：must_today 置顶带角标，
// 空档不渲染；档位来自结果头部行（shared/cronUrgency），老记录归 fyi。
// 呈现：有内容时是琥珀描边卡片（与侧栏待过目角标同一视觉语言），「已过目」为
// 品牌色主操作；无内容时渲染安静空态「都过目完了 ✓」（不再整块隐藏）。
// onPendingCountChange 通知页首「列表变了，重取 countPendingReview」。回传值是记录数，
// 只作刷新信号；标题与 tile 都读服务侧按任务折算的 countPendingReview。
// ============================================================================

import { formatDateTime } from '../../../utils/formatDateTime';
import React, { useCallback, useEffect, useState } from 'react';
import { isEditableTool } from '@shared/contract';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import type { CronUrgency, PermissionResponse, SessionAutomationRecord } from '@shared/contract';
import type { OutboundDraftInboxItem, ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import { RESTART_ORIGIN_PREFIX } from '@shared/i18n/restartOriginPrefix';
import { isCronUrgency } from '@shared/cronUrgency';
import { isCronPermissionDeniedMarker } from '@shared/cronPermissionDenied';
import { isIncompleteCronResult } from '@shared/cronRunDigest';
import { formatMailboxFollowUpDue } from '@shared/i18n/mailboxFollowUp';
import { Check, CircleCheck, Cloud, ExternalLink, Inbox, MessageSquareText, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { cronClient } from '../../../services/cronClient';
import { sessionAutomationClient } from '../../../services/sessionAutomationClient';
import ipcService from '../../../services/ipcService';
import { IPC_CHANNELS } from '@shared/ipc';
import { CRON_REVIEW_INBOX_TIMEOUTS } from '@shared/constants';
import { createLogger } from '../../../utils/logger';
import { localizeParkedApprovalClosureText } from '../../../utils/toolExecutionPresentation';
import { usableBashDescription } from '../../../utils/humanizeToolStep';
import { useSessionStore } from '../../../stores/sessionStore';
import { useAppStore } from '../../../stores/appStore';
import { useCronStore } from '../../../stores/cronStore';
import { useI18n } from '../../../hooks/useI18n';
import { UserRequestQuote } from '../../PermissionDialog/UserRequestQuote';
import { classifyPermissionDelivery } from '../../PermissionDialog/permissionDelivery';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { toast } from '../../../hooks/useToast';
import { Button } from '../../primitives/Button';
import { SensitiveStepParkedRow } from '../../PermissionDialog/SensitiveStepHandbackCard';
import { openCronLoginWallSite } from './cronLoginWallNotice';
import { CronReviewDigest } from './CronReviewDigest';
import { DeniedApprovalReplaySection } from './DeniedApprovalReplaySection';
import { OutboundDraftCard } from './OutboundDraftCard';
import { AutomationRoleChip } from './AutomationRoleChip';
import { voidedToolKey } from '@shared/utils/voidedFileTools';
import { folderDisplayName, ParkedArgsDisclosure } from './parkedArgsDisclosure';

const logger = createLogger('AutomationReviewInbox');

function voidedSummary(rows: ParkedApprovalInboxItem[], t: ReturnType<typeof useI18n>['t']): string {
  const copy = t.cronCenter.parkedVoided;
  const summary = interpolatePlural(copy.summary, rows.length);
  const counts = new Map<string, number>();
  for (const { voidReason } of rows) {
    if (voidReason) counts.set(voidReason, (counts.get(voidReason) ?? 0) + 1);
  }

  // Map preserves expanded row order. Only a strictly larger group breaks a tie.
  let distinct = 0;
  let affected = 0;
  let reason = '';
  for (const [text, count] of counts) {
    const localized = localizeParkedApprovalClosureText(text, t, copy.reasons);
    if (!localized) continue;
    distinct++;
    if (count > affected) {
      affected = count;
      reason = localized;
    }
  }
  if (!affected) return summary;
  const template = affected === rows.length ? copy.shared : distinct > 1 ? copy.mixed : copy.partial;
  return interpolate(template, { summary, reason, affected, distinct, total: rows.length });
}

// Decode only the persisted restart marker; never change host/storage titles.
function voidedToolTitle(title: string, copy: ReturnType<typeof useI18n>['t']['cronCenter']['parkedVoided']): string {
  const restarted = title.startsWith(RESTART_ORIGIN_PREFIX);
  const name = restarted ? title.slice(RESTART_ORIGIN_PREFIX.length) : title;
  const key = voidedToolKey(name);
  const known = Object.hasOwn(copy.tools, key) ? copy.tools[key as keyof typeof copy.tools] : undefined;
  const humanName = known ?? (/\s|[\u3400-\u9fff:：]/u.test(name) && !name.startsWith('mcp__') ? name : copy.action);
  return `${restarted ? copy.restartPrefix : ''}${humanName}`;
}

function reviewResultSessionId(record: SessionAutomationRecord): string | undefined {
  return record.config?.pendingReview?.resultSessionId ?? record.resultSessionId;
}

/** 三档分组（N-CRON-INBOX-URGENCY-TIER）：must_today 置顶带角标，空档不渲染；无档位/坏值一律归 fyi。 */
const URGENCY_SECTION_ORDER: readonly CronUrgency[] = ['must_today', 'can_wait', 'fyi'];

function recordUrgency(record: SessionAutomationRecord): CronUrgency {
  const urgency = record.config?.pendingReview?.urgency;
  return isCronUrgency(urgency) ? urgency : 'fyi';
}

type InboxCopy = ReturnType<typeof useI18n>['t']['cronCenter'];

function parkedToolTitle(
  item: ParkedApprovalInboxItem,
  copy: InboxCopy,
  language: 'zh' | 'en',
  t: ReturnType<typeof useI18n>['t'],
): string {
  const title = item.displayTool ?? item.tool ?? '';
  const restarted = title.startsWith(RESTART_ORIGIN_PREFIX);
  const name = (restarted ? title.slice(RESTART_ORIGIN_PREFIX.length) : title).trim();
  const knownTool = name.toLowerCase();
  const bashDesc = knownTool === 'bash'
    ? usableBashDescription('Bash', { description: item.displayAction, command: item.commandPreview ?? item.argsPreview }, t)
    : undefined;
  // The host may have already composed the target-specific approval title.
  // On restart displayTool can also be the original ID with only a prefix.
  // Destinations and paths in composed titles are literal approval targets.
  const hostTitle = item.displayTool && name !== item.tool && !name.startsWith('mcp_') && /[\s\p{Script=Han}]/u.test(name)
    ? name : undefined;
  const displayName = bashDesc ?? hostTitle
    ?? (knownTool === 'bash' || knownTool === 'write'
      ? copy.parkedVoided.tools[knownTool]
      : !name || name === 'unknown' ? copy.parkedPendingAction : toolUserLabel(name, language));
  return `${restarted ? copy.parkedVoided.restartPrefix : ''}${displayName}`;
}

function ParkedSessionTitle({ item, language }: { item: ParkedApprovalInboxItem; language: 'zh' | 'en' }) {
  const title = item.taskTitle ?? item.sessionTitle;
  return title ? <div className="truncate text-xs text-zinc-400" data-testid="parked-session-title">{getDisplaySessionTitle(title, language)}</div> : null;
}

function formatWaiting(requestedAt: number, copy: InboxCopy): string {
  const mins = Math.max(0, Math.floor((Date.now() - requestedAt) / 60_000));
  if (mins < 1) return copy.parkedWaitingLessThanMinute;
  if (mins < 60) return copy.parkedWaitingMinutes.replace('{n}', String(mins));
  const hrs = Math.floor(mins / 60);
  return hrs < 24
    ? copy.parkedWaitingHours.replace('{n}', String(hrs))
    : copy.parkedWaitingDays.replace('{n}', String(Math.floor(hrs / 24)));
}

interface AutomationReviewInboxProps {
  /** 待过目条数变化时回传（加载/刷新后都会调一次），供页首状态条显示 */
  onPendingCountChange?: (count: number) => void;
  onParkedResolved?: () => void;
  onParkedChange?: () => void;
  /** 卡片里「N 个操作等你确认」的 N（status==='pending' 的停车审批数）；页首 tile 并入同一个数 */
  onParkedPendingChange?: (count: number) => void;
  onDraftPendingChange?: (count: number) => void;
  /**
   * 外部新鲜度信号（Rework r1）：收件箱常驻挂载、只在 mount 时拉一次，停车审批
   * 发生在面板开着时不会自动出现。父级在等批准集合变化（出现/消失）时变更本值，
   * 收件箱随之重拉 listParkedApprovals——「去处理」才不会落到不含该审批的旧快照。
   */
  refreshSignal?: string | number;
}

/** 同一会话 + 同一可授权文件夹的待批写文件合并成一张卡（用户一次被问一次）。无 writeGrantFolder 的行仍一文件一卡。 */
type ParkedDisplayItem = ParkedApprovalInboxItem & { groupIds?: string[]; groupPaths?: string[] };

function groupParkedWrites(rows: ParkedApprovalInboxItem[]): ParkedDisplayItem[] {
  const out: ParkedDisplayItem[] = [];
  const groups = new Map<string, ParkedDisplayItem>();
  for (const row of rows) {
    if (row.status !== 'pending' || !row.writeGrantFolder || !row.sessionId) {
      out.push(row);
      continue;
    }
    const key = `${row.sessionId}\u0000${row.writeGrantFolder}`;
    const existing = groups.get(key);
    if (existing?.groupIds && existing.groupPaths) {
      existing.groupIds.push(row.id);
      existing.groupPaths.push(row.argsPreview ?? '');
    } else {
      const group: ParkedDisplayItem = { ...row, groupIds: [row.id], groupPaths: [row.argsPreview ?? ''] };
      groups.set(key, group);
      out.push(group);
    }
  }
  return out;
}

export const AutomationReviewInbox: React.FC<AutomationReviewInboxProps> = ({ onPendingCountChange, onParkedPendingChange, onDraftPendingChange, refreshSignal, onParkedResolved, onParkedChange }) => {
  const { t, language } = useI18n();
  const cc = t.cronCenter;
  const switchSession = useSessionStore((state) => state.switchSession);
  const setShowCronCenter = useAppStore((state) => state.setShowCronCenter);
  const [items, setItems] = useState<SessionAutomationRecord[]>([]);
  const [drafts, setDrafts] = useState<OutboundDraftInboxItem[]>([]);
  const [parked, setParked] = useState<ParkedApprovalInboxItem[]>([]);
  const [voidedExpanded, setVoidedExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // 标题与页首 tile 同一口径：服务侧 countPendingReview（按任务折算）。失败时保留上次值（从未成功过则标题回落到记录数）。
  const [reviewCount, setReviewCount] = useState<number | null>(null);

  const handleRerunLoginWall = async (record: SessionAutomationRecord) => {
    const jobId = record.sourceRefId;
    if (!jobId || busyId === record.id) return;
    setBusyId(record.id);
    try {
      await useCronStore.getState().triggerJob(jobId);
    } catch {
      // A failed manual retry must be visible; otherwise the finally refresh
      // makes the click look like it succeeded while the job remains parked.
      toast.error(cc.failureOther);
    } finally {
      setBusyId(null);
      load();
    }
  };

  const load = useCallback(() => {
    // 失败一律保留上一次的值（不清空、不回报 0），并 warn 留痕：服务掉线时「0」是假数。
    const warnFailed = (what: string) => (error: unknown) => {
      logger.warn(`Failed to load ${what}, keeping last known value`, {
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    };
    sessionAutomationClient.listPendingReview()
      .then((records) => {
        const list = records ?? [];
        setItems(list);
        onPendingCountChange?.(list.length);
      })
      .catch(warnFailed('pending review list'));
    sessionAutomationClient.countPendingReview()
      .then((count) => {
        if (typeof count === 'number') setReviewCount(count);
      })
      .catch(warnFailed('pending review count'));
    sessionAutomationClient.listParkedApprovals()
      .then((rows) => {
        const list = rows ?? [];
        if (list.some((row) => row.status === 'pending')) onParkedChange?.();
        setParked(list);
      })
      .catch(warnFailed('parked approvals'));
    sessionAutomationClient.listOutboundDrafts()
      .then(setDrafts)
      .catch(warnFailed('mail drafts'));
  }, [onPendingCountChange, onParkedChange]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  const parkedPendingCount = groupParkedWrites(parked).filter((item) => item.status === 'pending').length;
  const pendingActionCount = parkedPendingCount + drafts.length;
  useEffect(() => {
    onParkedPendingChange?.(parkedPendingCount);
  }, [onParkedPendingChange, parkedPendingCount]);
  useEffect(() => {
    onDraftPendingChange?.(drafts.length);
  }, [onDraftPendingChange, drafts.length]);

  // 页面停着时定时任务跑完也要自动刷新：可见时低频轮询，切回前台/窗口聚焦立即重拉。
  useEffect(() => {
    const isVisible = () => document.visibilityState === 'visible';
    const timer = setInterval(() => {
      if (isVisible()) load();
    }, CRON_REVIEW_INBOX_TIMEOUTS.POLL_INTERVAL);
    const onWake = () => {
      if (isVisible()) load();
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [load]);

  const handleResolveParked = async (item: ParkedDisplayItem, response: PermissionResponse) => {
    if (item.status !== 'pending') return; // orphaned 不可操作
    setBusyId(item.id);
    try {
      for (const id of (item.groupIds ?? [item.id]).slice(1)) {
        await ipcService.invoke(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, id, response, item.sessionId ?? undefined);
      }
      // 复用会话审批 IPC：同一 requestId 命中内存 pending，走 first-responder-wins 裁决口。
      // 宿主已死（进程重启）时 host 会把行标 orphaned 并回报 outcome——必须告知用户，
      // 不能让点击看起来「没反应」（2026-07-26 真机 D0）。重启后由台账接手执行了的
      // （resumed=executed 等）是送达，不能再报「已失效」——判据统一走 classifyPermissionDelivery。
      const delivery = classifyPermissionDelivery(await ipcService.invoke(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, item.id, response, item.sessionId ?? undefined,
      ));
      if (delivery === 'stale') {
        toast.info(item.kind === 'cloud_cron_approval' ? cc.parkedCloudUnavailable : cc.parkedResolveStale);
      }
      if (delivery === 'retryable') toast.error(cc.parkedResolveFailed);
    } catch {
      toast.error(cc.parkedResolveFailed);
    } finally {
      setBusyId(null);
      load(); // 无论成败都刷新：orphaned 转灰态 / 失败恢复可点
      onParkedResolved?.();
    }
  };

  // 一键授权此任务写这个文件夹：host 重新推导文件夹 + 落库授权 + 放行本次请求（专用 IPC，不传路径）。
  const handleGrantFolder = async (item: ParkedDisplayItem) => {
    if (item.status !== 'pending') return;
    setBusyId(item.id);
    try {
      const result = await cronClient.grantWriteFolderFromParkedApproval(item.id);
      if (!result || result.grant.status === 'rejected' || !result.released) {
        toast.info(cc.parkedResolveStale);
      } else if (result.grant.status === 'kept_existing') {
        // 没有新授权落库：只有被点的这条已放行，同卡其余文件逐个照常批准。
        for (const id of (item.groupIds ?? [item.id]).slice(1)) {
          await ipcService.invoke(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, id, 'allow', item.sessionId ?? undefined);
        }
        toast.info(cc.parkedAllowFolderKept);
      }
    } catch {
      toast.error(cc.parkedResolveFailed);
    } finally {
      setBusyId(null);
      load();
      onParkedResolved?.();
    }
  };

  const openResultSession = async (sessionId: string) => {
    await switchSession(sessionId);
    setShowCronCenter(false);
  };

  const handleOpenResult = async (record: SessionAutomationRecord) => {
    const sessionId = reviewResultSessionId(record);
    setBusyId(record.id);
    try {
      await sessionAutomationClient.markReviewed(record.id);
      if (sessionId) await openResultSession(sessionId);
      load();
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkReviewed = async (record: SessionAutomationRecord) => {
    setBusyId(record.id);
    try {
      await sessionAutomationClient.markReviewed(record.id);
      load();
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenLoginWallSite = (record: SessionAutomationRecord) => {
    const siteOrigin = record.config?.loginWall?.siteOrigin;
    if (siteOrigin) openCronLoginWallSite(siteOrigin, record.sourceRefId);
  };

  const voided = parked.filter((item) => item.status === 'voided');
  const foldVoided = voided.length >= 2;
  const hasContent = items.length > 0 || parked.length > 0 || drafts.length > 0;
  type ReviewRow = { record: SessionAutomationRecord; text?: string; index: number; primary: boolean };
  const urgencyGroups: Record<CronUrgency, ReviewRow[]> = {
    must_today: [],
    can_wait: [],
    fyi: [],
  };
  for (const record of items) {
    const tier = recordUrgency(record);
    const entries = record.config?.pendingReview?.digest?.triage?.items;
    if (!Array.isArray(entries) || !entries.some(entry => entry?.urgency === tier)
      || !entries.every(entry => isCronUrgency(entry?.urgency) && typeof entry.text === 'string' && entry.text.trim())) {
      urgencyGroups[tier].push({ record, index: 0, primary: true });
      continue;
    }
    const primaryIndex = entries.findIndex(entry => entry.urgency === tier);
    entries.forEach(({ urgency, text }, index) => {
      urgencyGroups[urgency].push({ record, text, index, primary: index === primaryIndex });
    });
  }

  const parkedArgs = (item: { tool: string; argsPreview?: string; groupPaths?: string[]; voidedFileLocation?: string }) => (
    <ParkedArgsDisclosure
      tool={item.tool}
      argsPreview={item.argsPreview}
      groupPaths={item.groupPaths}
      voidedFileLocation={item.voidedFileLocation}
      workingFolder={cc.parkedVoided.workingFolder}
      previewLabel={cc.parkedArgsPreviewLabel}
      groupSeparator={cc.parkedGroupFileSep}
      showCommand={t.automationPresentation.showCommand}
      showLocation={cc.parkedShowLocation}
    />
  );

  return (
    <div className="shrink-0 px-5 pt-4" data-testid="automation-review-inbox">
      {!hasContent ? (
        <div
          className="shrink-0 flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/40 px-4 py-2.5 text-xs text-zinc-500"
          data-testid="automation-review-all-clear"
        >
          <CircleCheck className="h-3.5 w-3.5 text-badge-success" />
          {cc.inboxAllClear}
        </div>
      ) : (
        <div className={`rounded-xl border border-badge-warning/25 bg-amber-500/5 px-4 py-3 ${drafts.length === 0 ? 'max-h-[32vh] overflow-y-auto' : ''}`}>
          {(parked.length > 0 || drafts.length > 0) && (
            <div className="mb-3" data-testid="parked-approval-group">
              {(drafts.length > 0 || parked.some((item) => item.status !== 'voided' && item.status !== 'expired')) && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-badge-warning">
                  <span className="flex items-center gap-2">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {interpolatePlural(cc.parkedTitle, pendingActionCount)}
                  </span>
                  {pendingActionCount === 1 && drafts.length === 0 && (
                    <span className="font-normal text-zinc-400" data-testid="parked-one-waiting-note">
                      {cc.parkedOneWaitingNote}
                    </span>
                  )}
                </div>
              )}
              {drafts.length > 0 && (
                <div className={`mb-2 grid items-start gap-2 ${drafts.length > 1 ? 'xl:grid-cols-2' : ''}`}>
                  {drafts.map((draft) => <OutboundDraftCard key={draft.id} draft={draft} onChange={load} />)}
                </div>
              )}
              <div className="space-y-1.5">
                {groupParkedWrites(parked).filter((item) => item.status !== 'voided').map((item) => {
                  const isInactive = item.status === 'orphaned' || item.status === 'expired';
                  const isPairing = item.kind === 'channel_pairing';
                  // 团队启动审批：复用会话卡的问句，只有批准 / 拒绝（没有「本次运行都允许」之类的铸权入口）。
                  const isLaunch = item.kind === 'launch';
                  const isExternal = item.riskClass === 'external';
                  // ADR-088 敏感步骤交回：单状态交回卡（[完成后继续]/[这步不做了]），
                  // 不出「每次都允许」铸权入口——host 侧对交回应答永不铸造授权。
                  if (item.sensitiveStep) {
                    return (
                      <div
                        key={item.id}
                        className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2 ${isInactive ? 'opacity-50' : ''}`}
                        data-testid="parked-approval-item"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-zinc-200">{parkedToolTitle(item, cc, language === 'en' ? 'en' : 'zh', t)}</div>
                          <ParkedSessionTitle item={item} language={language} />
                          <SensitiveStepParkedRow
                            step={item.sensitiveStep}
                            onRespond={(response) => { void handleResolveParked(item, response); }}
                            disabled={busyId === item.id || isInactive}
                          />
                        </div>
                      </div>
                    );
                  }
                  // A4 作用域提示：external 动作离开本机（暖色边框强调）；有 target 时点名去向。
                  // 非 external 审批卡不变（不加 scopeNote、不换边框）。
                  const scopeNote = isExternal && item.kind !== 'cloud_cron_approval'
                    ? cc.parkedScopeExternal.replace('{target}', item.standingGrantTarget ?? (parkedToolTitle(item, cc, language === 'en' ? 'en' : 'zh', t)))
                    : null;
                  // B4 铸权入口：仅 external + 能确定性提取 target 时出现（模型侧无入口）。
                  const canMintStanding = isExternal && !!item.standingGrantTarget;
                  return (
                    <div
                      key={item.id}
                      className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border ${isExternal ? 'border-badge-warning/40 bg-orange-500/[0.03]' : 'border-zinc-800 bg-zinc-950/50'} px-3 py-2 ${isInactive ? 'opacity-50' : ''}`}
                      data-testid="parked-approval-item"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 truncate text-sm text-zinc-200">
                          {isLaunch
                            ? interpolatePlural(t.decisionCard.swarm.question, item.launchMemberCount ?? 1)
                            : isPairing
                            ? cc.pairingTitle.replace('{channel}', item.pairingChannel === 'lark' ? 'Lark' : 'Feishu')
                            : item.groupIds && item.groupIds.length > 1 && item.writeGrantFolder
                              ? interpolatePlural(cc.parkedWriteGroupTitle, item.groupIds.length, { folder: folderDisplayName(item.writeGrantFolder) })
                              : (parkedToolTitle(item, cc, language === 'en' ? 'en' : 'zh', t))}
                          {isExternal && (
                            <span className="shrink-0 rounded bg-orange-500/15 px-1.5 py-0.5 text-[10px] text-badge-warning">
                              {cc.parkedExternalBadge}
                            </span>
                          )}
                          {item.handback && (
                            <span
                              className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-badge-warning"
                              data-testid="parked-handback-badge"
                            >
                              {cc.parkedHandback.badge}
                            </span>
                          )}
                        </div>
                        {!isPairing && <ParkedSessionTitle item={item} language={language} />}
                        {!isPairing && <UserRequestQuote details={item} labels={t.decisionCard.permission} />}
                        {isPairing && item.pairingCode && (
                          <div className="text-xs font-medium text-badge-warning" data-testid="pairing-code">
                            {cc.pairingCode.replace('{code}', item.pairingCode)}
                          </div>
                        )}
                        {isPairing && item.pairingSender && (
                          <div className="whitespace-pre-wrap break-words text-[11px] text-zinc-400">
                            {cc.pairingSender.replace('{sender}', item.pairingSender)}
                          </div>
                        )}
                        {scopeNote && (
                          <div className="whitespace-pre-wrap break-words text-[11px] text-badge-warning/80" data-testid="parked-scope-note">
                            {scopeNote}
                          </div>
                        )}
                        {/* 参数预览（host 已脱敏 + 截断）：命令与完整路径折在披露里；老行没有该字段不渲染 */}
                        {!isPairing && parkedArgs(item)}
                        {item.kind === 'tool_approval' && <ApprovalTechnicalDetails tool={item.tool} />}
                        <div className="text-[11px] text-zinc-500">
                          {item.status === 'expired' ? cc.parkedExpired : isInactive ? cc.parkedOrphaned : cc.parkedWaiting.replace('{duration}', formatWaiting(item.requestedAt, cc))}
                        </div>
                      </div>
                      {!isInactive && item.handback ? (
                        <>
                          {/* N-PERM-NL-RULES-K2 handback 行：出「我做完了 / 让 Neo 做这一次」两键，语义见 shared/nlRuleRestate */}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleResolveParked(item, 'user_did_it')}
                            disabled={busyId === item.id}
                            className="shrink-0 text-badge-success"
                            data-testid="parked-handback-done"
                          >
                            {cc.parkedHandback.userDidIt}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleResolveParked(item, 'allow')}
                            disabled={busyId === item.id}
                            className="shrink-0"
                            data-testid="parked-handback-let-neo"
                          >
                            {cc.parkedHandback.letNeoOnce}
                          </Button>
                        </>
                      ) : !isInactive && (
                        <>
                          <button /* ds-allow:button: 收件箱行内超小文本按钮（py-1 text-xs） */
                            onClick={() => handleResolveParked(item, 'allow')}
                            disabled={busyId === item.id}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-badge-success transition-colors hover:bg-emerald-500/10 hover:text-badge-success disabled:opacity-50"
                            data-testid="parked-approve"
                          >
                            <Check className="h-3.5 w-3.5" />
                            {cc.parkedApprove}
                          </button>
                          {canMintStanding && (
                            <button /* ds-allow:button: 同上，收件箱行内超小文本按钮 */
                              onClick={() => handleResolveParked(item, 'allow_standing')}
                              disabled={busyId === item.id}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-badge-warning transition-colors hover:bg-amber-500/10 hover:text-badge-warning disabled:opacity-50"
                              data-testid="parked-always-allow"
                              title={cc.parkedAlwaysAllow.replace('{target}', item.standingGrantTarget ?? '')}
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              {cc.parkedAlwaysAllow.replace('{target}', item.standingGrantTarget ?? '')}
                            </button>
                          )}
                          {item.writeGrantFolder && (
                            <button /* ds-allow:button: 同上，收件箱行内超小文本按钮 */
                              onClick={() => handleGrantFolder(item)}
                              disabled={busyId === item.id}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-badge-warning transition-colors hover:bg-amber-500/10 hover:text-badge-warning disabled:opacity-50"
                              data-testid="parked-allow-folder"
                              title={cc.parkedAllowFolderTitle.replace('{path}', item.writeGrantFolder)}
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              {cc.parkedAllowFolder.replace('{folder}', folderDisplayName(item.writeGrantFolder))}
                            </button>
                          )}
                          {(item.kind === 'tool_approval' || item.kind === undefined) && !item.forceConfirm && !isEditableTool(item.tool) && (!isExternal || !!item.standingGrantTarget) && (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={busyId === item.id}
                                onClick={() => handleResolveParked(item, 'allow_run')}
                                data-testid="parked-allow-run"
                              >
                                {cc.parkedAllowRun}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={busyId === item.id}
                                onClick={() => handleResolveParked(item, 'allow_24h')}
                                data-testid="parked-allow-24h"
                              >
                                {cc.parkedAllow24h}
                              </Button>
                            </>
                          )}
                          <button /* ds-allow:button: 同上，收件箱行内超小文本按钮 */
                            onClick={() => handleResolveParked(item, 'deny')}
                            disabled={busyId === item.id}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
                            data-testid="parked-reject"
                          >
                            <X className="h-3.5 w-3.5" />
                            {cc.parkedReject}
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
                {foldVoided && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-1 text-xs text-zinc-500" data-testid="parked-approval-voided-summary">
                    <span className="min-w-0 break-words">{voidedSummary(voided, t)}</span>
                    <Button variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" aria-expanded={voidedExpanded} data-testid="parked-approval-voided-toggle" onClick={() => setVoidedExpanded((expanded) => !expanded)}>
                      {voidedExpanded ? cc.parkedVoided.collapse : cc.parkedVoided.expand}
                    </Button>
                  </div>
                )}
                {(!foldVoided || voidedExpanded) && voided.map((item) => (
                  <div key={item.id} className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2 opacity-50" data-testid="parked-approval-voided">
                    <div className="truncate text-sm text-zinc-200">{voidedToolTitle(item.displayTool ?? item.tool, cc.parkedVoided)}</div>
                    <ParkedSessionTitle item={item} language={language} />
                    <div className="text-[11px] text-zinc-500">
                      {cc.parkedVoided.startedAt.replace('{time}', formatDateTime(item.requestedAt, language))}
                    </div>
                    {parkedArgs(item)}
                    <div className="text-[11px] text-zinc-500">
                      {cc.parkedVoidedLabel}{localizeParkedApprovalClosureText(item.voidReason, t) ?? item.voidReason}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {items.length > 0 && (
            <>
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-badge-warning" data-testid="automation-review-inbox-title">
                <Inbox className="h-3.5 w-3.5" />
                {cc.inboxTitle.replace('{count}', String(reviewCount ?? items.length))}
              </div>
              <div className="space-y-2.5">
                {URGENCY_SECTION_ORDER.map((tier) => {
                  const tierItems = urgencyGroups[tier];
                  if (tierItems.length === 0) return null;
                  const isMustToday = tier === 'must_today';
                  const sectionTitle = tier === 'must_today'
                    ? cc.inboxUrgencySectionMustToday
                    : tier === 'can_wait'
                      ? cc.inboxUrgencySectionCanWait
                      : cc.inboxUrgencySectionFyi;
                  return (
                    <div key={tier} data-testid={`automation-urgency-section-${tier}`}>
                      <div className={`mb-1.5 text-[11px] font-medium ${isMustToday ? 'text-badge-warning' : 'text-zinc-500'}`}>
                        {sectionTitle}
                      </div>
                      <div className="space-y-1.5">
                        {tierItems.map(({ record, text, index, primary }) => {
                        const isCloud = record.config?.runsOn === 'cloud';
                        const urgencyRaw = record.config?.pendingReview?.urgencyRaw;
                        const digest = record.config?.pendingReview?.digest;
                        const maxRunsReached = record.config?.pendingReview?.maxRunsReached;
                        // 需处理（N-CRON-RUN-COMPLETED-BUT-DENIED）：被拒且无产出的运行带琥珀徽章。
                        const permissionDenied = isCronPermissionDeniedMarker(record.config?.pendingReview?.permissionDenied);
                        const incomplete = !isCloud && isIncompleteCronResult(record.config?.pendingReview);
                        const resultSessionId = reviewResultSessionId(record);
                        const review = record.config?.pendingReview;
                        const cronBacked = record.type === 'cron' || record.type === 'external_event' || record.type === 'heartbeat';
                        const reviewSessionId = review?.resultSessionId ?? (review?.executionId ? resultSessionId : undefined);
                        const reviewRun = !isCloud && cronBacked && record.sourceRefId && reviewSessionId
                          ? { jobId: record.sourceRefId, sessionId: reviewSessionId, executionId: review?.executionId }
                          : undefined;
                        const hasPendingApproval = Boolean(
                          resultSessionId
                          && parked.some((item) => item.status === 'pending' && item.sessionId === resultSessionId),
                        );
                        return (
                        <div
                          key={`${record.id}:${index}`}
                          className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${isMustToday ? 'border-badge-warning/30 bg-amber-500/[0.04]' : 'border-zinc-800 bg-zinc-950/50'}`}
                          data-testid="automation-review-item"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="truncate text-sm text-zinc-200">{record.title}</div>
                              <AutomationRoleChip roleId={record.config?.roleId} />
                              {isMustToday && (
                                <span
                                  className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-badge-warning"
                                  data-testid="automation-urgency-badge"
                                >
                                  {cc.inboxUrgencyBadge}
                                </span>
                              )}
                              {(permissionDenied || incomplete) && (
                                <span
                                  className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-badge-warning"
                                  data-testid={permissionDenied ? 'automation-review-permission-denied' : 'automation-review-incomplete'}
                                >
                                  {permissionDenied
                                    ? (record.config?.pendingReview?.permissionDenied?.partialReport ? cc.partialReportBadge : cc.permissionDeniedBadge)
                                    : cc.incompleteBadge}
                                </span>
                              )}
                              {isCloud && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-badge-info/30 bg-blue-500/10 px-2 py-0.5 text-[10px] text-badge-info">
                                  <Cloud className="h-3 w-3" />
                                  {cc.locationCloud}
                                </span>
                              )}
                            </div>
                            {text && <div className="break-words text-sm text-zinc-300">{text}</div>}
                            {primary && <>
                            {digest && (
                              <CronReviewDigest
                                key={resultSessionId}
                                digest={text ? { ...digest, summaryLine: digest.triage?.notes, summaryText: undefined } : digest}
                                run={reviewRun}
                                trailing={hasPendingApproval ? (
                                  <span
                                    className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-badge-warning"
                                    data-testid="automation-review-digest-approval"
                                  >
                                    {cc.inboxDigestApprovalBadge}
                                  </span>
                                ) : undefined}
                              />
                            )}
                            {record.config?.pendingReview?.executionId && (
                              <DeniedApprovalReplaySection
                                compact
                                executionId={record.config.pendingReview.executionId}
                                denials={record.config.pendingReview.unattendedApprovalDenials ?? []}
                                replays={record.config.pendingReview.deniedApprovalReplays ?? []}
                                onReplayed={() => {
                                  load();
                                  void useCronStore.getState().loadRecentExecutions();
                                }}
                              />
                            )}
                            {maxRunsReached && (
                              <div className="whitespace-pre-wrap break-words text-[11px] text-badge-warning" data-testid="automation-review-max-runs">
                                {maxRunsReached.summary ?? interpolatePlural(cc.inboxMaxRunsReached, maxRunsReached.maxRuns)}
                              </div>
                            )}
                            {record.config?.pendingReview?.connectorLost?.summary && (
                              <div className="whitespace-pre-line text-[11px] text-badge-warning" data-testid="automation-review-connector-lost">
                                {record.config.pendingReview.connectorLost.summary}
                              </div>
                            )}
                            {record.config?.pendingReview?.mailboxFollowUpDue?.items.map((item) => (
                              <Button key={item.id} size="sm" variant="ghost" disabled={busyId === record.id}
                                className="h-auto max-w-full whitespace-normal text-left"
                                data-testid="automation-review-mailbox-follow-up"
                                onClick={() => { void openResultSession(item.sessionId); }}>
                                {formatMailboxFollowUpDue(language, item)}
                              </Button>
                            ))}
                            {urgencyRaw && (
                              <div className="whitespace-pre-wrap break-words text-[11px] text-zinc-500" data-testid="automation-urgency-raw">
                                {cc.inboxUrgencyRawPrefix}{urgencyRaw}
                              </div>
                            )}
                            {record.config?.missedNotice ? (
                              <div className="text-[11px] text-badge-warning" data-testid="automation-review-missed">
                                {record.config.missedNotice.reason === 'webhook-expired'
                                  ? interpolatePlural(cc.inboxWebhookExpired, record.config.missedNotice.count ?? 0)
                                  : cc.inboxMissedAt.replace(
                                    '{time}',
                                    formatDateTime(record.config.missedNotice.scheduledAt, language),
                                  )}
                              </div>
                            ) : record.config?.loginWall ? (
                              <div className="text-[11px] text-badge-warning" data-testid="automation-review-login-wall">
                                {cc.loginWallError.replace('{site}', record.config.loginWall.siteOrigin)}
                              </div>
                            ) : record.config?.pendingReview?.at != null && (
                              <div className="text-[11px] text-zinc-500">
                                {isCloud
                                  ? cc.inboxCloudCompleted.replace(
                                    '{time}',
                                    formatDateTime(record.config.pendingReview.at, language),
                                  )
                                  : formatDateTime(record.config.pendingReview.at, language)}
                              </div>
                            )}
                            </>}
                          </div>
                          {resultSessionId && (
                            <button /* ds-allow:button: 收件箱行内超小文本按钮（py-1 text-xs），primitive 最小 sm 仍更大 */
                              onClick={() => handleOpenResult(record)}
                              disabled={busyId === record.id}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-badge-info transition-colors hover:bg-blue-500/10 hover:text-badge-info disabled:opacity-50"
                            >
                              <MessageSquareText className="h-3.5 w-3.5" />
                              {cc.inboxOpenResult}
                            </button>
                          )}
                          {record.config?.loginWall?.siteOrigin && (
                            <>
                              <button /* ds-allow:button: 收件箱行内超小警示色文本按钮（px-2 py-1 text-xs），与同行「查看结果」同款，primitive 最小 sm 仍更大且无警示色 variant */
                                type="button"
                                onClick={() => handleOpenLoginWallSite(record)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-badge-warning transition-colors hover:bg-amber-500/10"
                                data-testid="automation-review-open-login-site"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                {cc.loginWallOpenSite}
                              </button>
                              {record.sourceRefId && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  loading={busyId === record.id}
                                  onClick={() => { void handleRerunLoginWall(record); }}
                                  data-testid="automation-review-login-wall-rerun"
                                >
                                  {cc.failureActionRunAgain}
                                </Button>
                              )}
                            </>
                          )}
                          {/* 「已过目」是收件箱的主操作（每条都要点的闭环动作），用品牌色主按钮；
                              「查看结果」是跳走的次操作，保持行内文本按钮。 */}
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => handleMarkReviewed(record)}
                            disabled={busyId === record.id}
                            leftIcon={<Check className="h-3.5 w-3.5" />}
                            data-testid="automation-review-done"
                          >
                            {text ? cc.inboxMarkRunDone : cc.inboxMarkDone}
                          </Button>
                        </div>
                        );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
