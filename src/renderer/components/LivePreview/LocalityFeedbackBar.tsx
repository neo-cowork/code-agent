// 定点反馈栏（可复用）— PPT 某页 / 表格某单元格选中后，输入反馈直接发给 agent 定向迭代。
// 锚点（文件路径 + slide_index/cell）由 buildLocalityFeedbackMessage 编进消息文本，
// 走 useMessageActionStore.sendPrompt 解耦发送通道，主循环按文本自路由到 ppt_edit/excel_edit。
// 与 Phase 1 网页 LivePreviewFrame 的内联反馈框同一 UX。

import React, { useCallback, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { localityFeedbackBarCopy } from '../../i18n/localityFeedbackBar';
import { useI18n } from '../../hooks/useI18n';
import { useMessageActionStore } from '../../stores/messageActionStore';
import {
  buildLocatorFeedbackMessage,
  buildLocalityFeedbackMessage,
  localityAnchorFromPresentationLocator,
  type LocalityAnchor,
} from '../../../shared/livePreview/localityFeedback';
import type { PresentationArtifactLocator } from '../../../shared/contract/artifactLocator';

type Props = {
  anchor: LocalityAnchor;
  locator?: never;
  /** 选中位置的可读标签，如 "第 3 页" / "单元格 B7" */
  locationLabel: string;
  /** 消息成功发出后通知选择面清理选中态。 */
  onSubmitted?: () => void;
} | {
  anchor?: never;
  locator: PresentationArtifactLocator;
  /** 选中位置的可读标签，如 "第 3 页" / "单元格 B7" */
  locationLabel: string;
  /** 消息成功发出后通知选择面清理选中态。 */
  onSubmitted?: () => void;
};

export const LocalityFeedbackBar: React.FC<Props> = ({ anchor, locator, locationLabel, onSubmitted }) => {
  const { language } = useI18n();
  const copy = localityFeedbackBarCopy[language];
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const sendPrompt = useMessageActionStore((s) => s.sendPrompt);
  // state 要等下一次渲染才变，同一帧里的连按靠它挡。
  const inFlight = useRef(false);

  const submit = useCallback(async () => {
    const feedback = text.trim();
    if (!feedback || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      // 文本给模型读，锚点给写前 guard 对账（ADR-040）。renderer 只报它诚实知道的
      // 坐标，revision 由 host 读源文件现算——这边送什么 revision 上去都不作数。
      const localityAnchor = locator ? localityAnchorFromPresentationLocator(locator) : anchor;
      const message = locator
        ? buildLocatorFeedbackMessage(locator, feedback, language)
        : buildLocalityFeedbackMessage(anchor, feedback, language);
      const delivery = await sendPrompt(message, { localityAnchor });
      // 没送达就留着文字和选中位置，用户可以直接再发一次。
      if (delivery?.outcome === 'failed') return;
      setText('');
      onSubmitted?.();
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [text, sendPrompt, anchor, locator, onSubmitted, language]);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-badge-info/30 bg-cyan-500/[0.06] px-3 py-2">
      <span
        className="min-w-0 max-w-full truncate text-[11px] font-medium text-badge-info"
        title={`${copy.prefix}${locationLabel}`}
      >
        {copy.prefix}{locationLabel}
      </span>
      <div className="flex min-w-0 grow shrink basis-56 items-center gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder={copy.placeholder}
          disabled={sending}
          className="min-w-0 flex-1 rounded border border-badge-info/30 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder-zinc-500 focus:border-badge-info focus:outline-none disabled:opacity-60"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={sending || !text.trim()}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-cyan-500/30 px-2.5 py-1 text-xs text-badge-info hover:bg-cyan-500/40 disabled:cursor-not-allowed disabled:opacity-40"
          title={copy.title}
        >
          <Send className="h-3 w-3 shrink-0" />
          {sending ? copy.sending : copy.send}
        </button>
      </div>
    </div>
  );
};

export default LocalityFeedbackBar;
