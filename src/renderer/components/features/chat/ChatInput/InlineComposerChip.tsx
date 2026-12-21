// ============================================================================
// InlineComposerChip - 文字流内联 chip（WorkBuddy phrase chip 模型）
// ============================================================================
//
// chip 是 composerStore / attachments 的渲染，不是数据源：
// - command → composerStore.pendingCommand（teal + 命令图标，复用 PendingCommandChip 配色）
// - skill   → composerStore.selectedSkillIds（zinc pill + emerald sparkle，同 SelectedCapabilityChips）
// - file    → attachments（zinc pill + 文件类型图标，同 AttachmentBar）
// 删除入口：hover 浮现 ×、chip 聚焦后 Delete/Backspace（onRemove → 对应 store 移除 →
// InputArea 的对账 effect 摘除 DOM 挂载点）。Backspace 紧贴 chip 的删除在 InputArea 键处理里。
//
// 渲染方式：React portal 进 contenteditable=false 的 DOM 挂载点（见 composerRichTextModel）。

import { useId, useState } from 'react';
import { BookOpen, FileOutput, History, Sparkles, Target, X } from 'lucide-react';
import type { AttachmentCategory } from '../../../../../shared/contract';
import { useI18n } from '../../../../hooks/useI18n';
import { AttachmentIcon } from './AttachmentBar';
import { COMMAND_ICONS } from './PendingCommandChip';
import type { InlineChipKind } from './composerRichTextModel';

// 尾段按半宽视觉单位封顶（ASCII=1、宽字符=2），避免中文文件名尾段过宽（如 4 个汉字+.pdf 达 12 单位）挤占头段甚至被裁切
const FILE_CHIP_TAIL_MAX_UNITS = 8;
const FILE_CHIP_HEAD_MIN_UNITS = 4;
// 无页数时短文件名无需拆分；有页数时为扩展名保留空间
const FILE_CHIP_SPLIT_MIN_UNITS = 12;

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || cp >= 0x1f300
  );
}

function charVisualUnits(ch: string): number {
  return isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
}

function visualWidthUnits(chars: string[]): number {
  let units = 0;
  for (const ch of chars) {
    units += charVisualUnits(ch);
  }
  return units;
}

function splitFileChipLabel(label: string, preserveExtension: boolean): { head: string; tail: string } {
  const chars = Array.from(label);
  const totalUnits = visualWidthUnits(chars);
  if (totalUnits <= FILE_CHIP_SPLIT_MIN_UNITS) {
    const dot = label.lastIndexOf('.');
    if (preserveExtension && dot > 0) {
      return { head: label.slice(0, dot), tail: label.slice(dot) };
    }
    return { head: label, tail: '' };
  }
  let tailUnits = 0;
  let splitAt = chars.length;
  while (splitAt > 0) {
    const nextUnits = charVisualUnits(chars[splitAt - 1]);
    if (tailUnits > 0 && tailUnits + nextUnits > FILE_CHIP_TAIL_MAX_UNITS) {
      break;
    }
    tailUnits += nextUnits;
    splitAt -= 1;
  }
  if (splitAt <= 0 || totalUnits - tailUnits < FILE_CHIP_HEAD_MIN_UNITS) {
    return { head: label, tail: '' };
  }
  return {
    head: chars.slice(0, splitAt).join(''),
    tail: chars.slice(splitAt).join(''),
  };
}

export interface InlineChipView {
  /** `${kind}:${id}`，与 DOM 挂载点 / store 条目对账 */
  key: string;
  kind: InlineChipKind;
  id: string;
  label: string;
  /** kind=file 时的附件类别（决定图标） */
  category?: AttachmentCategory;
  /** kind=file 且 category=image 时的缩略图（data URL）；缺省或加载失败回退图标 */
  thumbnail?: string;
  /** 文件名右侧的次要说明（如 PDF 页数）；缺省则只显示文件名 */
  description?: string;
  compactDescription?: string;
  /** 悬停提示（同名文件 chip 的相对路径）；缺省无 title */
  title?: string;
}

export function InlineComposerChip({
  chip,
  onRemove,
}: {
  chip: InlineChipView;
  onRemove: (chip: InlineChipView) => void;
}) {
  const { t } = useI18n();
  const descriptionId = useId();
  const [failedThumb, setFailedThumb] = useState<string | null>(null);
  const showThumb = chip.kind === 'file' && chip.category === 'image' && !!chip.thumbnail && failedThumb !== chip.thumbnail;

  const removeAria = chip.kind === 'command'
    ? t.pendingCommand.removeAria.replace('{name}', chip.label)
    : chip.kind === 'skill'
      ? t.selectedCapabilityChips.removeAria.replace('{name}', chip.label)
      : chip.kind === 'library'
        ? t.library.pinnedChipRemoveAria.replace('{title}', chip.label)
        : chip.kind === 'session'
          ? t.mentionPanel.removeSessionReference.replace('{title}', chip.label)
          : chip.kind === 'artifact'
            ? t.mentionPanel.removeArtifactReference.replace('{name}', chip.label)
        : t.chatInput.attachRemoveAria.replace('{name}', chip.label);

  const palette = chip.kind === 'command'
    ? 'border-badge-accent/30 bg-fuchsia-500/10 text-badge-accent hover:border-badge-accent/50'
    : chip.kind === 'library'
      ? 'border-badge-accent/30 bg-indigo-500/10 text-badge-accent hover:border-badge-accent/50'
      : 'border-zinc-700 bg-zinc-800/70 text-zinc-200 hover:border-zinc-500';
  const closeHover = chip.kind === 'command'
    ? 'text-badge-accent hover:bg-fuchsia-400/20 hover:text-badge-accent'
    : 'text-zinc-400 hover:bg-zinc-600/70 hover:text-zinc-100';

  const CommandIcon = chip.kind === 'command' ? (COMMAND_ICONS[chip.id] ?? Target) : null;
  const fileLabelParts = chip.kind === 'file' ? splitFileChipLabel(chip.label, !!chip.compactDescription) : null;
  // 所有文件芯片在 sm 以下收窄到 9.5rem（390px 下每行 2 个，含 10 个 PDF 也不超 200px 上限）；
  // 次要说明（如 PDF 页数）在窄屏用短文案，悬停与读屏始终使用完整说明。
  const widthCap = chip.kind === 'file'
    ? 'max-w-[9.5rem] sm:max-w-[220px]'
    : 'max-w-[220px]';
  const spacing = chip.compactDescription ? 'gap-0.5 px-1 sm:gap-1 sm:px-1.5' : 'gap-1 px-1.5';
  const chipTitle = chip.description
    ? `${chip.title ?? chip.label} · ${chip.description}`
    : chip.title;

  return (
    <span
      role="group"
      tabIndex={0}
      aria-label={chip.label}
      aria-describedby={chip.description ? descriptionId : undefined}
      title={chipTitle}
      data-inline-chip={chip.kind}
      onKeyDown={(event) => {
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        event.preventDefault();
        onRemove(chip);
      }}
      className={`group mx-px inline-flex ${widthCap} cursor-default select-none items-center ${spacing} overflow-hidden rounded-full border py-0.5 align-baseline text-xs transition-colors ${palette}`}
    >
      {chip.kind === 'command' && CommandIcon ? (
        <CommandIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : chip.kind === 'skill' ? (
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-badge-success" aria-hidden />
      ) : chip.kind === 'library' ? (
        <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : chip.kind === 'session' ? (
        <History className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : chip.kind === 'artifact' ? (
        <FileOutput className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : showThumb ? (
        <img
          src={chip.thumbnail}
          alt=""
          aria-hidden
          draggable={false}
          onError={() => setFailedThumb(chip.thumbnail ?? null)}
          className="h-5 w-5 shrink-0 rounded object-cover"
        />
      ) : (
        <AttachmentIcon category={chip.category ?? 'document'} className="h-3.5 w-3.5 shrink-0" />
      )}
      {fileLabelParts?.tail ? (
        <span className="inline-flex min-w-0 items-baseline overflow-hidden">
          <span data-chip-label-head="" className="min-w-0 truncate">{fileLabelParts.head}</span>
          <span data-chip-label-tail="" className="shrink-0 whitespace-pre">{fileLabelParts.tail}</span>
        </span>
      ) : (
        <span className="min-w-0 truncate">{chip.label}</span>
      )}
      {chip.compactDescription ? (
        <span
          aria-hidden="true"
          data-chip-description-short=""
          className="shrink-0 whitespace-nowrap text-zinc-500 sm:hidden"
        >
          {chip.compactDescription}
        </span>
      ) : null}
      {chip.description ? (
        <span
          id={descriptionId}
          data-chip-description=""
          className="hidden shrink-0 whitespace-nowrap text-zinc-500 sm:inline"
        >
          {chip.description}
        </span>
      ) : null}
      <button /* ds-allow:button: chip 删除是图标级小按钮，Button primitive 无此紧凑图标变体 */
        type="button"
        tabIndex={-1}
        onClick={() => onRemove(chip)}
        aria-label={removeAria}
        className={`-mr-0.5 shrink-0 rounded-full p-0.5 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 ${closeHover}`}
      >
        <X className="h-3 w-3" aria-hidden />
      </button>
    </span>
  );
}
