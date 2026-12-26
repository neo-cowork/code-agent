import { HumanizedText } from '../../HumanizedText';
import { getDisplaySessionTitle } from '../../../utils/sessionPresentation';
// ============================================================================
// Background Session Panel - 后台任务面板（composer 正上方的列内面板）
// ============================================================================
// 2026-10-11 rework：原 fixed bottom-4 right-4 浮层在常见窗宽下盖住发送键/模型切换/
// 上下文表（无槽验收实测 elementFromPoint(发送键中心)=面板本体）。改为 ChatView 列内、
// composer 正上方的文档流块（铺满 max-w-3xl 列）——参与布局，几何上不可能再压
// composer 控件；模态遮罩仍在其上（floatingPanel 档）。
// 2026-11-03（N-BGPANEL-STOP-TERMINAL）：终态行常驻面板直到用户清除（host 不再 3 秒
// 自动删），running 行给 Stop（走 AGENT_CANCEL）、终态行给 Clear（走 host dismiss）。
// Stop/Clear 与切前台按钮是兄弟节点，不嵌套（button 里套 button 是非法 HTML）。

import React from 'react';
import { SessionItemCards } from './SessionItemCards';
import { useSessionStore } from '../../../stores/sessionStore';
import { Play, CheckCircle, CircleStop, Hand, XCircle, Loader2, ChevronDown, ChevronUp, Square, Trash2 } from 'lucide-react';
import { getDeleteIncompleteText } from '@shared/i18n/deleteIncomplete';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { Z_LAYERS } from '../../../styles/zLayers';
import { useI18n } from '../../../hooks/useI18n';
import { BACKGROUND_TASK_DELETE_INCOMPLETE, RUN_ERROR_CODE_MAX_ITERATIONS } from '@shared/constants';
import { useTaskStore } from '../../../stores/taskStore';
import { useBackgroundFailureMessage } from '../../../hooks/useBackgroundFailureMessage';
import { useBackgroundStepOutcomes } from '../../../hooks/useBackgroundStepOutcomes';
import { deleteIncompleteFileNames } from '../../../utils/agentFailureCopy';
import { resolveBackgroundTerminalKey } from '../../../utils/terminalWord';
import { IconButton } from '../../primitives';
import { Button } from '../../primitives/Button';
import { backgroundFailureReason } from '../../../utils/backgroundFailureReason';
import type { Translations } from '../../../i18n';
import type { TaskBlockedCategory } from '@shared/contract/planning';
import { interpolatePlural } from '../../../i18n/interpolate';
import { BackgroundFailureActions } from './BackgroundFailureActions';
import { DeleteIncompleteActions } from './DeleteIncompleteActions';

interface BackgroundTaskLineLabels {
  /** 终态词：统一取 outcomeWords（与任务面板同一词表） */
  words: { completed: string; failed: string; stopped: string; failedTool: string; denied: string; warnings: string; waitingForUser: string };
  maxIterations: string;
  deleteIncomplete: (folder: BackgroundSessionInfo['deletePrivacyFolder']) => string;
  /** 失败原因被清洗掉时按类别兜底的一句话（与任务面板同一组文案） */
  blockedReason: Record<TaskBlockedCategory, string>;
}

/** 失败行的自由文本报错：行上只放一句原因，类别决定「下一步」，原文点开才显示 */
interface BackgroundFailureDetails {
  category: TaskBlockedCategory;
  detail?: string;
  modelRateLimit?: true;
}

/**
 * 条目状态行：running → 由组件渲染计时；终态 → 结果行。completionMessage 携带
 * 稳定 code（USER_CANCELLED / MAX_ITERATIONS_REACHED）时翻译成人话；失败行的自由文本
 * 只留一句与界面语言一致的原因（留不下就用类别文案），原文交给 failure.detail；
 * 完成行原样展示（engine 的终态消息），空则回落默认完成/失败行。
 */
function resolveBackgroundTaskStatusLine(
  session: Pick<BackgroundSessionInfo, 'status' | 'completionMessage' | 'deletePrivacyFolder'>,
  labels: BackgroundTaskLineLabels,
  terminal: ReturnType<typeof resolveBackgroundTerminalKey>,
  language: 'zh' | 'en',
  t: Translations,
  toolName?: string,
): { isRunning: boolean; line: string; failure?: BackgroundFailureDetails } {
  if (!terminal) return { isRunning: true, line: '' };
  const isRunning = session.status === 'running' && terminal !== 'cancelled-by-user';
  if (terminal === 'waiting-user-action') return { isRunning: false, line: labels.words.waitingForUser };
  if (terminal === 'cancelled-by-user') return { isRunning, line: labels.words.stopped };
  const message = session.completionMessage;
  if (message === BACKGROUND_TASK_DELETE_INCOMPLETE) return { isRunning: false, line: labels.deleteIncomplete(session.deletePrivacyFolder) };
  if (message === RUN_ERROR_CODE_MAX_ITERATIONS) {
    return { isRunning: false, line: labels.maxIterations, failure: session.status === 'failed' ? { category: 'logic' } : undefined };
  }
  if (session.status === 'failed') {
    if (!message?.trim()) return { isRunning: false, line: labels.words.failed, failure: { category: 'unknown' } };
    const { reason, category, detail, modelRateLimit } = backgroundFailureReason(message, language, t, toolName);
    let line = reason || labels.blockedReason[category];
    if (!reason && category === 'unknown' && detail) line += t.backgroundPanel.sentenceSeparator + t.backgroundPanel.unknownDetail;
    return { isRunning: false, line, failure: { category, detail, modelRateLimit } };
  }
  if (message) return { isRunning: false, line: message };
  const words: Partial<Record<typeof terminal, string>> = {
    'failed-unknown': labels.words.failed,
    'failed-tool': labels.words.failedTool,
    'failed-approval-denied': labels.words.denied,
    'completed-with-warnings': labels.words.warnings,
  };
  return { isRunning: false, line: words[terminal] ?? labels.words.completed };
}

interface DurationLabels {
  seconds: string;
  minutes: string;
  hours: string;
}

function formatBackgroundDuration(startedAt: number, now: number, labels: DurationLabels): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return labels.seconds.replace('{n}', String(seconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return labels.minutes.replace('{n}', String(minutes));
  return labels.hours.replace('{n}', String(Math.floor(minutes / 60))).replace('{m}', String(minutes % 60));
}

interface BackgroundSessionItemProps {
  session: BackgroundSessionInfo;
  /** 显示用主名：会话 store 里的实时标题优先，host 快照标题兜底 */
  title: string;
  onForeground: () => void;
  onStop: () => void;
  onClear: () => void;
  duration: string;
  labels: BackgroundTaskLineLabels;
  terminal: ReturnType<typeof resolveBackgroundTerminalKey>;
  foregroundAria: string;
  stopAria: string;
  clearAria: string;
}

const BackgroundSessionItem: React.FC<BackgroundSessionItemProps> = ({
  session,
  title,
  onForeground,
  onStop,
  onClear,
  duration,
  labels,
  terminal,
  foregroundAria,
  stopAria,
  clearAria,
}) => {
  const { t, language } = useI18n();
  const { message: completionMessage, toolName } = useBackgroundFailureMessage(session);
  const status = resolveBackgroundTaskStatusLine({ ...session, completionMessage }, labels, terminal, language, t, toolName);
  const { failure } = status;
  const line = status.isRunning ? duration : status.line;
  const waitingForUser = terminal === 'waiting-user-action';
  const cancelled = terminal === 'cancelled-by-user';
  const failedTool = terminal === 'failed-tool' || terminal === 'failed-approval-denied';
  const [rawErrorOpen, setRawErrorOpen] = React.useState(false);
  const statusIcon = waitingForUser ? <Hand className="w-4 h-4 text-badge-warning" />
    : cancelled ? <CircleStop className="w-4 h-4 text-zinc-400" />
    : failedTool ? <XCircle className="w-4 h-4 text-badge-danger" />
      : {
        running: <Loader2 className="w-4 h-4 animate-spin text-badge-info" />,
        completed: <CheckCircle className="w-4 h-4 text-badge-success" />,
        failed: <XCircle className="w-4 h-4 text-badge-danger" />,
      }[session.status];
  const isRunning = session.status === 'running';

  return (
    <div
      data-testid="background-session-item"
      data-status={waitingForUser ? 'user_action' : session.status}
      className="flex flex-wrap items-center gap-1 bg-zinc-700 rounded-lg pr-1"
    >
      <button
        onClick={onForeground}
        aria-label={foregroundAria}
        data-testid="background-session-foreground"
        className="flex-1 min-w-0 flex items-center gap-3 p-3 hover:bg-zinc-600/80 rounded-lg transition-colors text-left"
      >
        {statusIcon}
        <div className="flex-1 min-w-0">
          <div className="text-sm leading-5 font-medium text-zinc-200 truncate">
            {title}
          </div>
          <div className="text-sm leading-5 break-words text-zinc-400" data-testid="background-session-item-line">
            <HumanizedText text={line} />
          </div>
          {session.progress !== undefined && isRunning && (
            <div className="mt-1 h-1 bg-zinc-600 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-500 transition-all duration-300"
                style={{ width: `${session.progress}%` }}
              />
            </div>
          )}
        </div>
        <Play className="w-4 h-4 text-zinc-500" />
      </button>
      {isRunning ? (
        <IconButton
          icon={<Square className="fill-current" />}
          aria-label={stopAria}
          data-testid="background-session-stop"
          variant="danger"
          size="md"
          onClick={onStop}
        />
      ) : (
        <IconButton
          icon={<Trash2 />}
          aria-label={clearAria}
          data-testid="background-session-clear"
          variant="ghost"
          size="md"
          onClick={onClear}
        />
      )}
      {session.status === 'failed' && session.completionMessage === BACKGROUND_TASK_DELETE_INCOMPLETE && (
        <div className="basis-full px-2 pb-1">
          <DeleteIncompleteActions
            key={session.startedAt}
            sessionId={session.sessionId}
            attemptId={`${session.sessionId}-${session.startedAt}`}
            leftoverPaths={session.leftoverPaths}
            openSession
          />
        </div>
      )}
      {/* 下一步与原始报错放在切前台按钮之外：点「查看原始报错」不能把会话切走 */}
      {failure && (
        <div className="basis-full min-w-0 px-3 pb-2">
          <BackgroundFailureActions
            session={session}
            category={failure.category}
            modelRateLimit={failure.modelRateLimit}
            task={title}
            reason={line}
          />
          {failure.detail && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="md"
                className="-ml-1 mt-0.5 !rounded !px-1 !py-0.5 leading-5"
                aria-expanded={rawErrorOpen}
                data-testid="background-session-raw-error-toggle"
                onClick={() => setRawErrorOpen((open) => !open)}
              >
                {rawErrorOpen ? t.rendererHumanPipe.toolDetails.hideRawError : t.rendererHumanPipe.toolDetails.viewRawError}
              </Button>
              {rawErrorOpen && (
                <pre
                  className="mt-1 max-h-40 select-text overflow-auto whitespace-pre-wrap break-words rounded-md border border-zinc-600 bg-zinc-800 p-2 text-xs text-zinc-200"
                  data-testid="background-session-raw-error"
                >
                  {failure.detail}
                </pre>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export const BackgroundSessionPanel: React.FC = () => <><SessionRuns /><SessionItemCards /></>;

const SessionRuns: React.FC = () => {
  const { backgroundSessions, moveToForeground, stopBackgroundSession, dismissBackgroundSession } = useSessionStore();
  const { t, language } = useI18n();
  const liveSessions = useSessionStore((state) => state.sessions);
  // 实时标题：智能标题落地 / 用户改名后，host 快照里的标题是旧的
  const titleOf = (session: BackgroundSessionInfo): string => (
    (session.completionMessage === BACKGROUND_TASK_DELETE_INCOMPLETE ? deleteIncompleteFileNames(session.leftoverPaths) : undefined)
    ?? getDisplaySessionTitle(liveSessions.find((item) => item.id === session.sessionId)?.title || session.title, language)
  );
  // 前台已判定停止时，行里的词和图标先跟终态走，Stop/Clear 按钮仍跟随 host。
  const sessionStates = useTaskStore((state) => state.sessionStates);
  const stepOutcomes = useBackgroundStepOutcomes(backgroundSessions);
  const [isMinimized, setIsMinimized] = React.useState(true);
  const [now, setNow] = React.useState(() => Date.now());

  const rows = backgroundSessions.map(session => ({
    session,
    terminal: resolveBackgroundTerminalKey(session, {
      taskCancelled: sessionStates[session.sessionId]?.status === 'cancelled',
      toolStepOutcome: stepOutcomes[session.sessionId],
    }),
  }));
  const counts = new Map<typeof rows[number]['terminal'], number>();
  for (const { terminal } of rows) counts.set(terminal, (counts.get(terminal) ?? 0) + 1);
  const running = counts.has(null);

  // running 条目的计时行每秒走一格；全部终态后停表（面板常驻不该空转定时器）。
  React.useEffect(() => {
    if (isMinimized || !running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isMinimized, running]);

  if (backgroundSessions.length === 0) {
    return null;
  }

  // 等待接管既不计为结束，也不启动计时。步骤结果单列，避免混入 host 失败数。
  const finished = !running && !counts.has('waiting-user-action');
  const failed = counts.get('failed-unknown') ?? 0;
  const copy = t.backgroundPanel;
  const total = failed
    ? interpolatePlural(finished ? copy.finishedWithFailures : copy.summaryWithFailures, rows.length, { failed })
    : interpolatePlural(finished ? copy.minimizedFinishedLabel : copy.minimizedLabel, rows.length);
  const summaryParts = [total];
  for (const key of ['waiting-user-action', 'failed-tool', 'failed-approval-denied', 'completed-with-warnings'] as const) {
    const count = counts.get(key);
    if (count) summaryParts.push(`${t.outcomeWords[key].timeline.label} × ${count}`);
  }
  const summary = summaryParts.join(' · ');
  const durationLabels = {
    seconds: t.backgroundPanel.durationSeconds,
    minutes: t.backgroundPanel.durationMinutes,
    hours: t.backgroundPanel.durationHours,
  };
  const incomplete = t.outcomeWords['delete-incomplete'].detail;
  const lineLabels = {
    deleteIncomplete: (folder: BackgroundSessionInfo['deletePrivacyFolder']) => t.chat.delegationReceipt.failureDetail
      .replace('{status}', incomplete.label).replace('{reason}', getDeleteIncompleteText(language, folder).reason),
    words: {
      completed: t.outcomeWords.completed.timeline.label,
      failed: t.outcomeWords['failed-unknown'].timeline.label,
      stopped: t.backgroundPanel.stoppedLine,
      failedTool: t.outcomeWords['failed-tool'].timeline.label,
      denied: t.outcomeWords['failed-approval-denied'].timeline.label,
      warnings: t.outcomeWords['completed-with-warnings'].timeline.label,
      waitingForUser: t.outcomeWords['waiting-user-action'].timeline.label,
    },
    maxIterations: t.backgroundPanel.maxIterationsLine,
    blockedReason: t.taskPanel.taskBlockedReason,
  };

  return (
    <div className="w-full shrink-0 chat-col-pad pb-1" data-testid="background-session-panel">
      <div className="mx-auto flex w-full max-w-3xl">
        {isMinimized ? (
          <Button
            type="button"
            variant="ghost"
            size="md"
            onClick={() => {
              setNow(Date.now());
              setIsMinimized(false);
            }}
            aria-expanded={false}
            title={copy.minimizedAria}
            data-testid="background-session-panel-collapsed"
            className="w-full !justify-start leading-5"
            style={{ zIndex: Z_LAYERS.floatingPanel }}
          >
            {running && <Loader2 className="w-4 h-4 animate-spin text-badge-info" />}
            <span className="truncate" title={summary}>{summary}</span>
            <ChevronDown className="w-4 h-4" />
          </Button>
        ) : (
          <div className="w-full min-w-0" style={{ zIndex: Z_LAYERS.floatingPanel }}>
            <div className="flex items-center justify-between px-4 py-1">
              <h3 className="text-sm leading-5 font-medium text-zinc-200">{copy.title}</h3>
              <IconButton
                icon={<ChevronUp />}
                aria-label={copy.collapseAria}
                aria-expanded
                variant="ghost"
                onClick={() => setIsMinimized(true)}
              />
            </div>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {rows.map(({ session, terminal }) => (
                <BackgroundSessionItem
                  key={`${session.sessionId}-${session.startedAt}`}
                  session={session}
                  title={titleOf(session)}
                  onForeground={() => moveToForeground(session.sessionId)}
                  onStop={() => void stopBackgroundSession(session.sessionId, session.backgroundedAt)}
                  onClear={() => void dismissBackgroundSession(session.sessionId)}
                  duration={terminal ? '' : formatBackgroundDuration(session.startedAt, now, durationLabels)}
                  labels={lineLabels}
                  terminal={terminal}
                  foregroundAria={t.backgroundPanel.foregroundAria.replace('{title}', titleOf(session))}
                  stopAria={t.backgroundPanel.stopAria.replace('{title}', titleOf(session))}
                  clearAria={t.backgroundPanel.clearAria.replace('{title}', titleOf(session))}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default BackgroundSessionPanel;
