import { HumanizedText } from './HumanizedText';
// ============================================================================
// Toast - Global short-feedback toast notification component
//
// 语义分流规范（Wave 1 #9）：
//   - 仅承载 3 秒短反馈，永久锚定右上角安全区（top-14 right-4），绝不再飘在正中
//     （left-1/2 -translate-x-1/2 / bottom-32），不遮挡聊天内容、输入发送区、底部决策卡，
//     并与输入框上方的 MeetingBar 及独立 MeetingReminderSlot 彻底分槽不堆叠。
//   - 通过 useTopBannerClearance 实时响应顶部 0/1/2 条状态条的异步挂载/卸载/缩放，
//     绝不压住顶部状态条的「去开启」「去接入」「×」按钮。
//   - 会一直留着等用户处理的提醒（placement: 'chat'，如后台任务超时的「重新运行」）不能用浮层：
//     它会一直压住消息。由 ChatNoticeRow 在聊天列里占一行，把消息往下推；聊天列不在屏上时
//     （二级页、设置、右栏专注态）才回到右上角。
//   - 环境故障（如系统通知被关闭）由 NotificationEnvStatusBar + NotificationSettingsDot 承载，
//     不进入本组件。
// ============================================================================

import React from 'react';
import { Check, X, Info, AlertTriangle } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import { useToastStore, type Toast, type ToastType } from '../hooks/useToast';
import { BASE_CORNER_TOP_OFFSET_PX, registerTopBanner, useTopBannerClearance } from '../hooks/useTopBannerClearance';
import { Z_LAYERS } from '../styles/zLayers';
import { setToastReserve } from './toastReserve';

const ICON_MAP: Record<ToastType, React.ReactNode> = {
  success: <Check className="h-3.5 w-3.5" />,
  error: <X className="h-3.5 w-3.5" />,
  info: <Info className="h-3.5 w-3.5" />,
  warning: <AlertTriangle className="h-3.5 w-3.5" />,
};

const COLOR_MAP: Record<ToastType, string> = {
  success: 'border-badge-success/40 text-badge-success',
  error: 'border-red-500/40 text-badge-danger',
  info: 'border-badge-info/40 text-badge-info',
  warning: 'border-badge-warning/40 text-badge-warning',
};

const ROW_COLOR_MAP: Record<ToastType, string> = {
  success: 'border-badge-success/30 bg-badge-success/10 text-badge-success',
  error: 'border-red-500/30 bg-red-500/10 text-badge-danger',
  info: 'border-badge-info/30 bg-badge-info/10 text-badge-info',
  warning: 'border-badge-warning/30 bg-badge-warning/10 text-badge-warning',
};

const CORNER_ANCHOR_CLASS =
  'pointer-events-none fixed top-14 right-4 flex flex-col items-end gap-2 max-w-sm';

const ToastBody: React.FC<{ toast: Toast; textClass: string }> = ({ toast: t, textClass }) => {
  const removeToast = useToastStore((state) => state.removeToast);
  const { t: copy } = useI18n();
  return (
    <>
      {/* 高度上限（现象 11）：超长错误原文（如几十条 lineage findings）超出滚动，
          不许一条 toast 占满半个屏幕。 */}
      <span className={`${textClass} text-zinc-200 break-words max-h-40 overflow-y-auto`}><HumanizedText text={t.message} /></span>
      {t.action && (
        <button /* ds-allow:button: toast 内的描边小动作钮（不再提示），Button primitive 的主按钮语义不符 */
          onClick={() => {
            t.action?.onClick();
            if (!t.action?.keepOpen) removeToast(t.id);
          }}
          className="shrink-0 rounded border border-zinc-600 px-2 py-0.5 text-xs text-zinc-300 hover:border-zinc-400 hover:text-zinc-100"
        >
          <HumanizedText text={t.action.label} />
        </button>
      )}
      <button
        aria-label={copy.common.close}
        onClick={() => removeToast(t.id)}
        className="ml-auto text-zinc-500 hover:text-zinc-300 shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </>
  );
};

// More rows than fit scroll. A new one, such as the wrong-conversation hint, must not start out of view.
const revealRow = (row: HTMLElement | null) => row?.scrollIntoView?.({ block: 'nearest' });

/** Notices that wait for the user, as rows of the chat column. They push the messages down instead of covering them. */
export const ChatNoticeRow: React.FC = () => {
  const toasts = useToastStore((state) => state.toasts);
  const rows = toasts.filter((t) => t.placement === 'chat');

  React.useLayoutEffect(() => {
    useToastStore.setState({ chatRowMounted: true });
    return () => useToastStore.setState({ chatRowMounted: false });
  }, []);

  if (rows.length === 0) return null;

  return (
    <div ref={registerTopBanner} data-testid="chat-notice-row" className="shrink-0 max-h-40 overflow-y-auto">
      {rows.map((t) => (
        <div key={t.id} ref={revealRow} role="alert" className={`flex items-center gap-2 border-b px-3 py-1.5 ${ROW_COLOR_MAP[t.type]}`}>
          <span className="shrink-0">{ICON_MAP[t.type]}</span>
          <ToastBody toast={t} textClass="min-w-0 text-xs" />
        </div>
      ))}
    </div>
  );
};

export const ToastContainer: React.FC = () => {
  const { toasts: allToasts, chatRowMounted } = useToastStore();
  const toasts = chatRowMounted ? allToasts.filter((t) => t.placement !== 'chat') : allToasts;
  const topOffset = useTopBannerClearance(toasts.length > 0);

  // Toast 已迁移至右上角固定槽位，不再压在会话列表底缘；保持 --toast-reserve 契约归零，
  // 避免历史消费方（TurnBasedTraceView Footer）无故留白。
  React.useLayoutEffect(() => {
    setToastReserve(0);
  }, [toasts.length]);

  React.useEffect(() => () => {
    setToastReserve(0);
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="toast-container"
      data-toast-slot="corner"
      className={CORNER_ANCHOR_CLASS}
      style={{
        zIndex: Z_LAYERS.toast,
        ...(topOffset > BASE_CORNER_TOP_OFFSET_PX ? { top: `${topOffset}px` } : {}),
      }}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-start gap-2 px-3 py-2.5 elevation-l3 popover-enter rounded-2xl ${COLOR_MAP[t.type]}`}
          role="alert"
        >
          <span className="text-sm font-bold shrink-0 mt-0.5">{ICON_MAP[t.type]}</span>
          <ToastBody toast={t} textClass="text-sm" />
        </div>
      ))}
    </div>
  );
};
