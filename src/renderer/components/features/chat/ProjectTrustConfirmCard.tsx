// ============================================================================
// ProjectTrustConfirmCard - 发送失败气泡上的「确认并重发」入口
// ============================================================================
// 旧项目 Source 身份快照缺失时发送被 422 PROJECT_SOURCE_TRUST 拒（人话句子已在
// 失败气泡正文里，由 agentRunErrors 给）。这张卡只做恢复动作：点按钮 → 调宿主
// /api/project/confirm-source-trust（只带 sessionId，路径/Source 集合全由服务端
// 现读）→ 成功后走既有失败重发路径（messageActionStore.regenerateMessage，复用
// 原 clientMessageId 原样重发）；确认失败保留原因说明，目录缺失或变更时打开既有项目设置重新选择。
// ============================================================================

import React, { useCallback, useRef, useState } from 'react';
import { ProjectSettingsDialog } from '../../ProjectSettingsDialog';
import { Button } from '../../primitives/Button';
import { useI18n } from '../../../hooks/useI18n';
import { useMessageActionStore } from '../../../stores/messageActionStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { clearFailedSend, updateFailedSendReason } from '../../../stores/failedSendOutbox';
import ipcService from '../../../services/ipcService';
import type { projectTrustTurnCardZh } from '../../../i18n/projectTrust';
import type { TraceNode } from '@shared/contract/trace';

type ConfirmState = 'idle' | 'confirming' | 'sent' | 'failed';
type FailureReason = keyof typeof projectTrustTurnCardZh.projectTrustConfirm.reasons;

type Confirmation = {
  confirmed?: boolean;
  reason?: string;
  code?: string;
  status?: number;
  folderName?: string;
};

function isNetworkFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === 'AbortError') return true;
  return error instanceof TypeError
    && typeof message === 'string'
    && /fetch|network|load failed/i.test(message);
}

// 每种失败都落到一句点名原因的话，没有通用兜底句（FB-1185/1202/1334/1388/1415 只看到通用句）。
function failureReason(outcome: unknown, reasons: Record<FailureReason, string>, thrown: boolean): FailureReason {
  if (outcome && typeof outcome === 'object') {
    const { confirmed, reason, code, status } = outcome as Confirmation;
    if (typeof reason === 'string' && Object.hasOwn(reasons, reason)) return reason as FailureReason;
    // projectTrust route errors, transport tags, and serverErrors middleware use distinct codes.
    switch (code) {
      case 'PROJECT_TRUST_CONFIRM_INVALID_BODY': return 'invalid_body';
      case 'PROJECT_TRUST_CONFIRM_SESSION_NOT_FOUND': return 'session_not_found';
      case 'INTERNAL_SERVER_ERROR':
      case 'INVALID_RESPONSE': return 'server_error';
      case 'NETWORK_ERROR': return 'request_failed';
      case 'UNAUTHORIZED':
      case 'FORBIDDEN': return 'request_rejected';
    }
    if (typeof code === 'string') {
      if (/^HTTP_5\d{2}$/.test(code)) return 'server_error';
      if (code === 'HTTP_429') return 'rate_limited';
      if (/^HTTP_4\d{2}$/.test(code)) return 'request_rejected';
    }
    if (typeof status === 'number') {
      if (status >= 500) return 'server_error';
      if (status === 429) return 'rate_limited';
      if (status >= 400) return 'request_rejected';
    }
    // 宿主明确拒绝、但原因不在这版词条里：页面比宿主旧，刷新后能看到具体原因。
    if (!thrown && confirmed === false) return 'confirm_declined';
  }
  if (isNetworkFailure(outcome)) return 'request_failed';
  // 抛错却没有 HTTP 状态：请求没发出去就在本页出了错；拿到回包却没有确认结论：按回包无效算 Neo 处理出错。
  return thrown ? 'client_error' : 'server_error';
}

export function ProjectTrustConfirmCard({ node, sessionId }: {
  node: TraceNode;
  sessionId?: string;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const copy = t.turnCard.projectTrustConfirm;
  const storedReason = node.metadata?.sendFailureKind;
  const showStoredReason = node.metadata?.sendFailureAfterConfirmation === true
    || storedReason === 'source_missing'
    || storedReason === 'identity_changed';
  const presetReason = showStoredReason && typeof storedReason === 'string' && Object.hasOwn(copy.reasons, storedReason)
    ? storedReason as FailureReason
    : undefined;
  const presetMissing = presetReason === 'source_missing' && !node.metadata?.sendFailureAfterConfirmation;
  const presetFolder = typeof node.metadata?.sendFailureFolderName === 'string'
    ? node.metadata.sendFailureFolderName
    : undefined;
  const [state, setState] = useState<ConfirmState>(presetReason ? 'failed' : 'idle');
  const [failure, setFailure] = useState<{ reason: FailureReason; folderName?: string } | undefined>(
    presetReason ? { reason: presetReason, folderName: presetFolder } : undefined,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const confirming = useRef(false);
  const messageId = node.messageId || (node.id.endsWith('-text') ? node.id.slice(0, -5) : node.id);
  // 锚点绑了失败时的会话就用它——跨会话重发等于把内容发进别的会话。
  const anchorSessionId = typeof node.metadata?.retrySessionId === 'string'
    ? node.metadata.retrySessionId
    : sessionId;
  const retryClientMessageId = typeof node.metadata?.retryClientMessageId === 'string'
    ? node.metadata.retryClientMessageId
    : undefined;

  const projectId = useSessionStore((store) => store.sessions.find((session) => session.id === anchorSessionId)?.projectId);
  const reason = failure?.reason;
  const failureText = reason ? copy.reasons[reason].replace('{name}', failure?.folderName || copy.folder) : '';
  const canReselect = Boolean(projectId) && (reason === 'source_missing' || reason === 'identity_changed');

  const onConfirm = useCallback(async () => {
    if (confirming.current) return;
    confirming.current = true;
    setState('confirming');
    const fail = (reason: FailureReason, folderName?: string) => {
      const metadata = { sendFailureKind: reason, sendFailureFolderName: folderName, sendFailureAfterConfirmation: true };
      if (anchorSessionId && retryClientMessageId) {
        updateFailedSendReason(anchorSessionId, retryClientMessageId, metadata);
      }
      const sessions = useSessionStore.getState();
      if (!anchorSessionId || sessions.currentSessionId === anchorSessionId) {
        sessions.setMessages(sessions.messages.map((message) => message.id === messageId
          ? { ...message, metadata: { ...message.metadata, ...metadata } }
          : message));
      }
      setFailure({ reason, folderName });
      setState('failed');
    };
    try {
      const pending = ipcService.unsafeInvoke<Confirmation>(
        'project:confirm-source-trust',
        { sessionId: anchorSessionId },
      );
      if (!pending) throw new Error('Project trust confirmation bridge unavailable');
      const confirmed = await pending;
      if (confirmed?.confirmed !== true) {
        fail(failureReason(confirmed, copy.reasons, false), confirmed?.folderName);
        return;
      }
      if (anchorSessionId && useSessionStore.getState().currentSessionId !== anchorSessionId) {
        setFailure(undefined);
        setState('idle');
        return;
      }
      // 确认成功：复用既有失败重发路径，原 clientMessageId 原样重发
      const resent = useMessageActionStore.getState().regenerateMessage(messageId);
      if (!resent) {
        setFailure(undefined);
        setState('idle');
        return;
      }
      // 这句「需要你确认」到此已经过时：从时间线和失败发件箱里拿掉，
      // 否则它会一直挂在新回复上面（真跑实测），读起来像确认没生效。
      const sessions = useSessionStore.getState();
      if (anchorSessionId && retryClientMessageId) clearFailedSend(anchorSessionId, retryClientMessageId);
      if (!anchorSessionId || sessions.currentSessionId === anchorSessionId) {
        sessions.setMessages(sessions.messages.filter((message) => message.id !== messageId));
      }
      setState('sent');
    } catch (error) {
      const folderName = error && typeof error === 'object'
        ? (error as Confirmation).folderName
        : undefined;
      fail(failureReason(error, copy.reasons, true), folderName);
    } finally {
      confirming.current = false;
    }
  }, [anchorSessionId, copy.reasons, messageId, retryClientMessageId]);

  if (state === 'sent') return null;
  // 气泡已经写了「找不到文件夹」这句。首屏只留重新选择，不再把同一句画第二遍，也不给确认按钮。
  const missingFolderAction = presetMissing
    && failure?.reason === 'source_missing'
    && (state === 'failed' || state === 'confirming');
  return (
    <div className="mt-2" data-testid="project-trust-confirm">
      {missingFolderAction ? (
        <Button
          size="sm"
          variant="secondary"
          loading={state === 'confirming'}
          onClick={() => setSettingsOpen(true)}
        >
          {copy.reselect}
        </Button>
      ) : (
        <div className="flex flex-col items-start gap-2">
          {state === 'failed' && (
            <>
              <span className="text-[13px] text-text-secondary">{failureText}</span>
              {canReselect && (
                <Button size="sm" variant="secondary" onClick={() => setSettingsOpen(true)}>
                  {copy.reselect}
                </Button>
              )}
            </>
          )}
          <Button size="sm" variant="secondary" loading={state === 'confirming'} onClick={() => void onConfirm()}>
            {copy.button}
          </Button>
        </div>
      )}
      {settingsOpen && projectId && (
        <ProjectSettingsDialog
          projectId={projectId}
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onSaved={(detail) => {
            setSettingsOpen(false);
            if (detail) void onConfirm();
          }}
        />
      )}
    </div>
  );
}
