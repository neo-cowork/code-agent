// 设计工作区的纯类型 + 常量 + prompt 构造器（无 React 依赖，可单测）。
// 原型 prompt 的硬约束与设计上下文移植自竞品 Kun（sdd-prototype-prompt /
// sdd-design-context），详见 内部文档。
import { DESIGN_DEVICE_PRESETS, type DesignDeviceId } from '@shared/constants';
import {
  DESIGN_MODEL_CONTEXT,
  DESIGN_MODEL_CONTINUE_EDIT_PROMPT,
  DESIGN_MODEL_IMAGE_PROMPT,
  DESIGN_MODEL_PROTOTYPE_PROMPT,
  DESIGN_MODEL_SURFACE_LABELS,
  DESIGN_MODEL_TONE_OPTIONS,
} from '../../i18n/designModelText';
import type { DesignSelectionContext } from './designSelectionContext';
import { selectionPromptHint } from './designSelectionContext';

/** 把设备预设映射成预览 iframe 的 CSS 宽度（桌面满宽，平板/手机定宽）。 */
export function designDeviceWidth(id: DesignDeviceId): string {
  const width = DESIGN_DEVICE_PRESETS.find((d) => d.id === id)?.width;
  return width != null ? `${width}px` : '100%';
}

/** 版本快照文件名（按创建时间戳编码，便于排序与解析）。 */
export function versionFileName(ts: number): string {
  return `v-${ts}.html`;
}

/** 从版本快照文件名解析出时间戳；非法名返回 null。 */
export function parseVersionTs(fileName: string): number | null {
  const m = /^v-(\d+)\.html$/i.exec(fileName);
  return m ? Number(m[1]) : null;
}

/** 导出到下载目录时的文件名（带时间戳避免覆盖）。 */
export function prototypeExportName(ts: number): string {
  return `neo-prototype-${ts}.html`;
}

/** 设计稿/信息图 PDF 导出文件名（带时间戳避免覆盖）。 */
export function imagePdfExportName(ts: number): string {
  return `neo-design-${ts}.pdf`;
}

/** 画布产物打包 PPTX 导出文件名（带时间戳避免覆盖）。 */
export function canvasPptxExportName(ts: number): string {
  return `neo-design-${ts}.pptx`;
}

/** 设计语境的表层定位：品牌主导（设计即产品）vs 产品主导（设计服务产品）。 */
export type DesignSurface = 'brand' | 'product';

/** 产物类型：网页(HTML) / 设计稿(图) / 信息图(图) / 演示稿(slides) / 视频。
 *  注：UI 按「交付媒介」聚合呈现——网页=prototype，图={mockup,infographic}，演示稿=slides，视频=video。 */
export type DesignOutputType = 'prototype' | 'mockup' | 'infographic' | 'slides' | 'video';

/** 视频生成模式：文生视频 / 图生视频。 */
export type DesignVideoMode = 't2v' | 'i2v';

/** 出图尺寸比例（映射到通义万相 size，见 imageGenerationService）。 */
export type DesignAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';

/** 设计上下文，注入 prompt 以约束品牌/语气并规避 AI 默认审美。 */
export type DesignContextInput = {
  surface?: DesignSurface;
  brandColor?: string;
  tone?: readonly string[];
};

/** 语气候选项（对齐 Kun SDD_DESIGN_TONE_OPTIONS）。 */
export const DESIGN_TONE_OPTIONS = DESIGN_MODEL_TONE_OPTIONS;

const SURFACE_LABEL: Record<DesignSurface, string> = DESIGN_MODEL_SURFACE_LABELS;

/**
 * 把设计上下文渲染成 prompt 行。无内容时返回空数组，调用方可无条件展开。
 * 显式禁止 AI 默认审美（紫蓝渐变 / 米色底 / 弹跳缓动…），与 P2 设计质量
 * 自检 hook 同源，前置约束 + 事后自检双保险。
 */
export function formatDesignContextLines(ctx: DesignContextInput | undefined): string[] {
  if (!ctx) return [];
  const parts: string[] = [];
  if (ctx.surface) parts.push(`- Surface: ${SURFACE_LABEL[ctx.surface]}`);
  if (ctx.brandColor) {
    parts.push(DESIGN_MODEL_CONTEXT.brandColorLine(ctx.brandColor));
  }
  if (ctx.tone && ctx.tone.length > 0) parts.push(DESIGN_MODEL_CONTEXT.toneLine(ctx.tone));
  if (parts.length === 0) return [];
  return [
    DESIGN_MODEL_CONTEXT.header,
    ...parts,
    DESIGN_MODEL_CONTEXT.antiAiLine,
  ];
}

export type BuildPrototypePromptInput = {
  /** 用户的需求描述。 */
  requirement: string;
  /** 工作区相对的预留写入路径，Agent 必须写到这里。 */
  reservedPath: string;
  designContext?: DesignContextInput;
};

/**
 * 交互 HTML 原型的回合 prompt：产出单文件可交互 HTML 并用文件工具写到预留路径。
 * 硬约束移植自 Kun：单文件、纯 raw HTML、增量写入、以 </html> 收尾。
 *
 * 注意：刻意要求「先写骨架再用 Edit 增量扩展」。dogfood 实测，让 MiMo 把整页 HTML
 * 塞进一次 Write 的工具入参里流式吐，会在 ~1KB 处中断（incomplete tool call）导致
 * 文件写不完；分小块增量写每块都能稳定流完。设计草稿目录已豁免游戏校验，增量写不再
 * 触发 artifact repair（详见借鉴清单 Bug B）。
 */
export function buildPrototypePrompt(input: BuildPrototypePromptInput): string {
  const requirement = input.requirement.trim();
  const lines = [
    DESIGN_MODEL_PROTOTYPE_PROMPT.intro,
    DESIGN_MODEL_PROTOTYPE_PROMPT.reservedPathLine(input.reservedPath),
    '',
    DESIGN_MODEL_PROTOTYPE_PROMPT.hardRulesHeader,
    DESIGN_MODEL_PROTOTYPE_PROMPT.ruleSingleFile(input.reservedPath),
    DESIGN_MODEL_PROTOTYPE_PROMPT.ruleIncremental,
    DESIGN_MODEL_PROTOTYPE_PROMPT.ruleOnlyFile,
    DESIGN_MODEL_PROTOTYPE_PROMPT.ruleRawHtml,
    DESIGN_MODEL_PROTOTYPE_PROMPT.ruleRealTags,
    DESIGN_MODEL_PROTOTYPE_PROMPT.rulePlaceholderImg,
    DESIGN_MODEL_PROTOTYPE_PROMPT.ruleClosing,
  ];
  const ctxLines = formatDesignContextLines(input.designContext);
  if (ctxLines.length > 0) lines.push('', ...ctxLines);
  if (requirement) lines.push('', DESIGN_MODEL_PROTOTYPE_PROMPT.requirementHeader, requirement);
  return lines.join('\n');
}

/** 圈选到的原型元素定位信息（来自预览 iframe 注入脚本的 postMessage）。 */
type PrototypeSelection = {
  /** 元素标签名（小写），如 button / h1。 */
  tag?: string;
  /** 元素可见文案（截断）。 */
  text?: string;
  /** 元素的 CSS 选择器路径，供 Agent 在源 HTML 中定位。 */
  selector?: string;
};

export type BuildContinueEditPromptInput = {
  /** 现有原型文件路径，Agent 在其上做局部 Edit。 */
  reservedPath: string;
  /** 用户的修改指令。 */
  instruction: string;
  /** 可选：圈选的目标元素，注入后让 Agent 定向修改。 */
  selection?: PrototypeSelection;
};

/**
 * 「在同一原型上续编」的回合 prompt：约束 Agent 用 Edit 对现有文件做最小局部修改，
 * 不重写整页、不新建文件、仍以 `</html>` 收尾。带圈选元素时附上目标定位，让模型
 * 定向改而非全局猜。与 buildPrototypePrompt（首次生成，Write 骨架 + 增量）互补。
 */
export function buildContinueEditPrompt(input: BuildContinueEditPromptInput): string {
  const instruction = input.instruction.trim();
  const lines = [
    DESIGN_MODEL_CONTINUE_EDIT_PROMPT.intro,
    DESIGN_MODEL_CONTINUE_EDIT_PROMPT.fileLine(input.reservedPath),
    '',
    DESIGN_MODEL_CONTINUE_EDIT_PROMPT.hardRulesHeader,
    DESIGN_MODEL_CONTINUE_EDIT_PROMPT.ruleMinimalEdit(input.reservedPath),
    DESIGN_MODEL_CONTINUE_EDIT_PROMPT.ruleOnlyFile,
    DESIGN_MODEL_CONTINUE_EDIT_PROMPT.ruleRawHtml,
  ];
  const sel = input.selection;
  if (sel && (sel.selector || sel.tag || sel.text)) {
    lines.push('', DESIGN_MODEL_CONTINUE_EDIT_PROMPT.targetHeader);
    if (sel.selector) lines.push(DESIGN_MODEL_CONTINUE_EDIT_PROMPT.selectorLine(sel.selector));
    if (sel.tag) lines.push(DESIGN_MODEL_CONTINUE_EDIT_PROMPT.tagLine(sel.tag));
    if (sel.text) lines.push(DESIGN_MODEL_CONTINUE_EDIT_PROMPT.textLine(sel.text));
  }
  if (instruction) lines.push('', DESIGN_MODEL_CONTINUE_EDIT_PROMPT.instructionHeader, instruction);
  return lines.join('\n');
}

const IMAGE_OUTPUT_LABEL: Record<Exclude<DesignOutputType, 'prototype' | 'slides' | 'video'>, string> =
  DESIGN_MODEL_IMAGE_PROMPT.outputLabels;

export type BuildImagePromptInput = {
  requirement: string;
  outputType: Exclude<DesignOutputType, 'prototype' | 'slides' | 'video'>;
  designContext?: DesignContextInput;
  selectionContext?: DesignSelectionContext | null;
};

/**
 * 设计稿 / 信息图的图像生成 prompt：直连图像模型（通义万相）用的干净图像描述，
 * 不是给 Agent 的工具调用指令。把需求 + 品牌色/语气/表层定位拼成逗号分隔的视觉描述。
 */
export function buildImagePrompt(input: BuildImagePromptInput): string {
  const requirement = input.requirement.trim();
  const label = IMAGE_OUTPUT_LABEL[input.outputType];
  const parts: string[] = [requirement || label];
  const ctx = input.designContext;
  if (ctx?.brandColor) parts.push(DESIGN_MODEL_IMAGE_PROMPT.brandColorPart(ctx.brandColor));
  if (ctx?.tone && ctx.tone.length > 0) parts.push(DESIGN_MODEL_IMAGE_PROMPT.tonePart(ctx.tone));
  if (ctx?.surface === 'brand') parts.push(DESIGN_MODEL_IMAGE_PROMPT.brandSurfacePart);
  parts.push(
    input.outputType === 'infographic'
      ? DESIGN_MODEL_IMAGE_PROMPT.infographicLayoutPart
      : DESIGN_MODEL_IMAGE_PROMPT.mockupLayoutPart,
  );
  const hint = selectionPromptHint(input.selectionContext);
  const joined = parts.join(DESIGN_MODEL_IMAGE_PROMPT.partSeparator);
  return hint ? `${joined}\n\n${hint}` : joined;
}
