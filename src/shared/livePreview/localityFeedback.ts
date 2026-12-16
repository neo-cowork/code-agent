import {
  slideIndexFromPartName,
  type ArtifactLocatorV1,
  type ArtifactRevision,
  type PresentationArtifactLocator,
} from '../contract/artifactLocator';
import {
  formatDiffHunkFeedback,
  formatDocxLocalityFeedback,
  formatHtmlLocalityFeedback,
  formatPptLocalityFeedback,
  formatSheetLocalityFeedback,
  type LocalityFeedbackLanguage,
  type UserDataFence,
} from '../i18n/localityFeedbackMessages';
import type { PresentationPackageIndexEntry } from '../ooxml/presentationPackageIndex';

/** 摘录进 <user-data> 前换掉字面闭合标签，否则用户文本能让数据块提前闭合。 */
export function sanitizeUserData(value: string): string {
  return value.replace(/<\/user-data>/g, '<\\/user-data>');
}

const USER_DATA_FENCE: UserDataFence = {
  open: '<user-data>',
  close: '</user-data>',
  sanitize: sanitizeUserData,
};

const HTML_LOCALITY_BUBBLE_HEADER = '[Local feedback] In the static HTML preview you selected an element in "';

/**
 * 英文网页定点反馈的气泡只显示选区摘要和用户诉求。
 * 绝对路径、选择器、数据分隔符和编辑指令仍留在原消息里给模型读。
 * 中文模板和其他消息原样返回。
 */
export function readableHtmlLocalityFeedback(source: string): string {
  if (!source.startsWith(HTML_LOCALITY_BUBBLE_HEADER)) return source;
  const nameEnd = source.indexOf('" (file: ', HTML_LOCALITY_BUBBLE_HEADER.length);
  if (nameEnd < 0) return source;
  const name = source.slice(HTML_LOCALITY_BUBBLE_HEADER.length, nameEnd);
  const visibleMark = '\nVisible text: ';
  const visibleAt = source.indexOf(visibleMark);
  const dataEnd = source.indexOf(`\n${USER_DATA_FENCE.close}`);
  if (visibleAt < 0 || dataEnd <= visibleAt) return source;
  const excerpt = source.slice(visibleAt + visibleMark.length, dataEnd);
  const requestMark = '\nRequest for this element: ';
  const requestAt = source.indexOf(requestMark, dataEnd);
  const instructionAt = requestAt < 0 ? -1 : source.indexOf('\nEdit the HTML file above.', requestAt);
  if (requestAt < 0 || instructionAt < 0) return source;
  let request = source.slice(requestAt + requestMark.length, instructionAt);
  if (request.endsWith('.')) request = request.slice(0, -1);
  if (!name || !request) return source;
  const summary = excerpt === '(no visible text)'
    ? `Selected element in ${name}`
    : `Selected "${excerpt}" in ${name}`;
  return `${summary}\n${request}`;
}

// 定点反馈 loop — 产物锚点 → 消息文本构造器（Phase 2/3：PPT / 表格）
//
// 网页(Phase 1)走结构化 envelope.livePreviewSelection + workbenchTurnContext 注入；
// PPT/表格(Phase 2/3)不走 envelope 字段（slide_index/cell 套不进 SelectedElementInfo），
// 而是把锚点（文件路径 + 页码/单元格）编进消息文本，让模型自路由到 ppt_edit/excel_edit。
// 消息格式经真模型 E2E 验证（scripts/acceptance/locality-feedback-ppt-e2e.ts）。

/** PPT 某页锚点：overlay 点选某页时已知 0-based slide_index + 背后 .pptx 路径 */
export interface PptLocalityAnchor {
  kind: 'ppt';
  /** 要编辑的 .pptx 绝对路径（design_ppt 预览的 pptxPath） */
  filePath: string;
  /** 0-based 幻灯片索引（DesignPptPreview 的 selectedIndex，直接对应 ppt_edit.slide_index） */
  slideIndex: number;
  /** 展示名（标题/文件名），仅用于消息可读性 */
  displayName?: string;
}

/**
 * 上传 PPT 的真实 package locator 选择。renderer 只回传 host 已解析出的目标字段；
 * revision 不作为信任输入，host 收到后会重读文件并重新生成 locator。
 */
export interface PptLocatorLocalityAnchor {
  kind: 'ppt-locator';
  filePath: string;
  displayIndex: number;
  relationshipId: string;
  slidePartName: string;
  textFingerprint: string;
  displayName?: string;
}

/** 表格某单元格/区域锚点：overlay 点选单元格时已知 cell 引用 + 文件路径 */
export interface SheetLocalityAnchor {
  kind: 'sheet';
  /** 要编辑的表格文件绝对路径 */
  filePath: string;
  /** 单元格引用，如 "B7"；区域用 "A1:C2" */
  cell: string;
  /** 工作表名，如 "Sheet1"（缺省让模型用默认表） */
  sheetName?: string;
  displayName?: string;
}

/** Word：paragraphIndex 已来自 document.xml 全量 `<w:p>` 序列，不是 mammoth 可见序号。 */
export interface DocxLocalityAnchor {
  kind: 'docx';
  filePath: string;
  paragraphIndex: number;
  text: string;
  paragraphType: 'heading' | 'paragraph' | 'list-item';
  level?: number;
  displayName?: string;
}

export interface HtmlLocalityAnchor {
  kind: 'html';
  /** 要编辑的 HTML 文件绝对路径 */
  filePath: string;
  /** 元素的 CSS 选择器路径，供 agent 在源文件中定位 */
  selector: string;
  /** 元素标签名（小写），如 button / h1 */
  tag?: string;
  /** 元素可见文案（截断），帮模型确认找对了 */
  text?: string;
  displayName?: string;
}

export type LocalityAnchor =
  | PptLocalityAnchor
  | PptLocatorLocalityAnchor
  | SheetLocalityAnchor
  | DocxLocalityAnchor
  | HtmlLocalityAnchor;

export function localityAnchorFromPresentationLocator(
  locator: PresentationArtifactLocator,
): PptLocatorLocalityAnchor {
  return {
    kind: 'ppt-locator',
    filePath: locator.artifact.filePath,
    displayIndex: locator.target.displayIndex,
    relationshipId: locator.target.relationshipId,
    slidePartName: locator.target.slidePartName,
    textFingerprint: locator.target.textFingerprint,
    displayName: locator.display.label,
  };
}

/**
 * 把产物锚点 + 用户反馈文本拼成发给 agent 的消息。
 * 返回的字符串直接走 useMessageActionStore.sendPrompt → 主循环按文本自路由到对应编辑工具。
 * language 缺省 zh，中文与迁出前逐字节相同。
 */
export function buildLocalityFeedbackMessage(
  anchor: LocalityAnchor,
  feedback: string,
  language: LocalityFeedbackLanguage = 'zh',
): string {
  const text = feedback.trim();
  switch (anchor.kind) {
    case 'ppt':
      // legacy 锚点里显示页与 slide_index 是同一个数（连续 deck 的巧合）。
      return formatPptLocalityFeedback(language, anchor.filePath, anchor.displayName, anchor.slideIndex + 1, anchor.slideIndex, text);
    case 'ppt-locator': {
      const slideIndex = slideIndexFromPartName(anchor.slidePartName);
      if (slideIndex === null) throw new Error(`Invalid PPT locator slidePartName: ${anchor.slidePartName}`);
      return formatPptLocalityFeedback(language, anchor.filePath, anchor.displayName, anchor.displayIndex + 1, slideIndex, text);
    }
    case 'sheet':
      return formatSheetLocalityFeedback(language, anchor.filePath, anchor.displayName, anchor.cell, anchor.sheetName, text);
    case 'docx':
      return formatDocxLocalityFeedback(language, anchor.filePath, anchor.displayName, anchor.paragraphIndex, anchor.text, text, USER_DATA_FENCE);
    case 'html':
      return formatHtmlLocalityFeedback(language, anchor.filePath, anchor.displayName, anchor.selector, anchor.tag, anchor.text, text, USER_DATA_FENCE);
  }
}

/**
 * 代码改动块（turn diff hunk）反馈的定位信息。
 *
 * 不走 LocalityAnchor 联合类型：host 的 upgradeLegacyAnchor / 写前 guard 只理解
 * 产物坐标（幻灯片/单元格/段落），代码行没有 revision 可对账——锚点送上去反而
 * 会被误升级。行号基于本轮改动结束时的磁盘文件（权威 diff 的 newText）。
 */
export interface DiffHunkFeedbackTarget {
  filePath: string;
  /**
   * 新文件 1-based 行（含两端）；纯删除块 = 锚行，语义见 deletionAnchor
   * （'after' 时 startLine = 新文件长度 + 1，指最后一行之后）。
   */
  startLine: number;
  endLine: number;
  /** 块内 diff 摘录（+/- 前缀），文件此后有变动时供模型重新定位 */
  excerpt: string;
  /** 纯删除块的锚点语义（与 TurnDiffHunk.deletionAnchor 同源）；有新增行的块不传 */
  deletionAnchor?: 'before' | 'after' | null;
}

/**
 * 改动卡块级反馈消息（一次性消息，非持久评论线程）。
 * 与 buildLocalityFeedbackMessage 同族句式：[代码定点反馈] 头 + 文件路径/位置（行范围，
 * 纯删除块写删除位置=插入点语义）+ <user-data> 摘录（同 docxMessage 的数据非指令警告）
 * + 诉求 + 只改这一块。
 */
export function buildDiffHunkFeedbackMessage(
  target: DiffHunkFeedbackTarget,
  feedback: string,
  language: LocalityFeedbackLanguage = 'zh',
): string {
  return formatDiffHunkFeedback(language, target, feedback.trim(), USER_DATA_FENCE);
}

/**
 * ArtifactLocatorV1 → 发给模型的定点反馈消息（ADR-040 A1 的 deterministic serializer）。
 *
 * 对 Excel 与生成的 PPT，输出与 buildLocalityFeedbackMessage 逐字节一致——迁移到 V1
 * 不改变模型看到的任何东西，既有 prompt 回归测试即是这条的门。
 */
export function buildLocatorFeedbackMessage(
  locator: ArtifactLocatorV1,
  feedback: string,
  language: LocalityFeedbackLanguage = 'zh',
): string {
  const text = feedback.trim();
  const filePath = locator.artifact.filePath;
  const displayName = locator.display.label;

  switch (locator.target.kind) {
    case 'sheet-range':
      return formatSheetLocalityFeedback(language, filePath, displayName, locator.target.a1, locator.target.sheetName, text);
    case 'ppt-slide': {
      const slideIndex = slideIndexFromPartName(locator.target.slidePartName);
      if (slideIndex === null) {
        throw new Error(`Invalid locator slidePartName: ${locator.target.slidePartName}`);
      }
      return formatPptLocalityFeedback(language, filePath, displayName, locator.target.displayIndex + 1, slideIndex, text);
    }
    case 'docx-paragraph':
      return formatDocxLocalityFeedback(
        language,
        filePath,
        displayName,
        locator.target.paragraphIndex,
        locator.display.excerpt ?? '',
        text,
        USER_DATA_FENCE,
      );
  }
}

/**
 * legacy LocalityAnchor → ArtifactLocatorV1（ADR-040 A3 兼容适配器）。
 *
 * revision 必须由 host 侧现算后传入：legacy 锚点根本没有这个字段，而 V1 的
 * fail-closed 语义要求它必填。renderer 传上来的任何 revision 都不算数。
 *
 * PPT 的 relationshipId / slidePartName / textFingerprint 必须来自 C1 presentation
 * package resolver；legacy 锚点只保留 screenshot selectedIndex 的交互输入，不能自行
 * 推导执行坐标。resolvedPresentationTarget 为空或与 selectedIndex 不一致时 fail-closed。
 *
 * 返回 null = 这个锚点拿不到诚实的 V1，继续走 legacy 字符串路径（不上 guard，行为与
 * 今天完全一致）。表格仅剩一种情况：**无 sheetName 的表格锚点**。V1 把 sheetName
 * 当必填生产项。现行生产者
 *    （SpreadsheetBlock）已随锚点发出真实表名，走不到这条；真缺时宁可退回 legacy，
 *    也不猜一个表名去改用户的工作簿。
 */
const sheetFileFallback = { zh: '表格' } as const;

export function locatorFromLegacyAnchor(
  anchor: LocalityAnchor,
  revision: ArtifactRevision,
  resolvedPresentationTarget: PresentationPackageIndexEntry | null,
): ArtifactLocatorV1 | null {
  if (anchor.kind === 'ppt') {
    if (resolvedPresentationTarget?.displayIndex !== anchor.slideIndex) return null;
    return {
      version: 1,
      artifact: { kind: 'presentation', filePath: anchor.filePath, revision },
      target: { kind: 'ppt-slide', ...resolvedPresentationTarget },
      display: { label: anchor.displayName || anchor.filePath.split('/').pop() || 'PPT' },
    };
  }

  // ppt-locator 与 docx 都由 host 侧 resolver 重新读取真实文件后升级；
  // 兼容适配器这里只处理仍可直接表达诚实坐标的 sheet anchor。
  if (anchor.kind !== 'sheet' || !anchor.sheetName) return null;

  return {
    version: 1,
    artifact: { kind: 'spreadsheet', filePath: anchor.filePath, revision },
    target: { kind: 'sheet-range', sheetName: anchor.sheetName, a1: anchor.cell },
    display: { label: anchor.displayName || anchor.filePath.split('/').pop() || sheetFileFallback.zh },
  };
}
