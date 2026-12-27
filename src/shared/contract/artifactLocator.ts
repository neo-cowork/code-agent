// ADR-040 — Artifact Locator 契约：预览定点与编辑目标的唯一对账口径。
//
// 为什么要有这层：预览侧算出的「位置」和编辑工具用的「位置」一直是两套坐标系，中间
// 没有翻译层也没有校验。用户点了表格第 4 行，预览按数组下标算 A1、写侧按 xlsx 原始
// 行号执行，两边各错各的，且**静默改错**——不报错，用户（非程序员）根本发现不了。
//
// 这个 envelope 只统一四件事：产物身份、revision、显示标签、失败语义。坐标本身保持
// 各自领域原生语义（Excel 的 A1、PPT 的 slide part、Word 的 <w:p> 序数），不造一个
// 跨产物的通用 index——那只会再加一层换算，也就再加一个错位点。

type ArtifactKind = 'spreadsheet' | 'presentation' | 'document';

export interface ArtifactRevision {
  algorithm: 'sha256';
  value: string;
}

/** Excel：sheetName 是必填生产项。缺了它写侧会静默落到第一张表（excelEdit.ts getWorksheet）。 */
interface SheetRangeTarget {
  kind: 'sheet-range';
  sheetName: string;
  /** B7 或 A1:C2 */
  a1: string;
}

/** PPT：slidePartName 是执行身份，displayIndex 只是人类标签，两者不可互推。 */
interface PptSlideTarget {
  kind: 'ppt-slide';
  /** 0-based，只用于 UI 与对账，绝不直接作为写入坐标 */
  displayIndex: number;
  relationshipId: string;
  /** ppt/slides/slide7.xml */
  slidePartName: string;
  textFingerprint: string;
}

/** Word：document.xml 全部 <w:p> 的 0-based 序数（与写侧同谓词），指纹作安全闸。 */
interface DocxParagraphTarget {
  kind: 'docx-paragraph';
  partName: 'word/document.xml';
  paragraphIndex: number;
  textFingerprint: string;
  previousTextFingerprint?: string;
  nextTextFingerprint?: string;
}

type ArtifactLocatorTarget = SheetRangeTarget | PptSlideTarget | DocxParagraphTarget;

export interface ArtifactLocatorV1 {
  version: 1;
  artifact: {
    kind: ArtifactKind;
    filePath: string;
    revision: ArtifactRevision;
  };
  target: ArtifactLocatorTarget;
  display: { label: string; excerpt?: string };
}

export type PresentationArtifactLocator = ArtifactLocatorV1 & {
  artifact: ArtifactLocatorV1['artifact'] & { kind: 'presentation' };
  target: PptSlideTarget;
};

type PresentationPreviewState = 'ready' | 'libreoffice-missing' | 'conversion-failed';

export interface PresentationPagePreview {
  locator: PresentationArtifactLocator;
  title?: string;
  text: string[];
  /** 缓存中的逐页截图；降级态没有此字段，仍可点击文字大纲选页。 */
  screenshotPath?: string;
}

/** C2b/C2c：上传附件与 Workspace 共用的 picker 数据模型。 */
export interface PresentationPagePreviewResult {
  filePath: string;
  state: PresentationPreviewState;
  pages: PresentationPagePreview[];
  error?: string;
}

export type ArtifactLocatorValidation =
  | { ok: true; locator: ArtifactLocatorV1 }
  | { ok: false; reason: string };

/** 产物 kind 与 target kind 的唯一合法配对。错配一律 fail-closed。 */
const TARGET_KIND_BY_ARTIFACT: Record<ArtifactKind, ArtifactLocatorTarget['kind']> = {
  spreadsheet: 'sheet-range',
  presentation: 'ppt-slide',
  document: 'docx-paragraph',
};

const SHA256_HEX = /^[0-9a-f]{64}$/;
const A1_REF = /^[A-Z]{1,3}[1-9][0-9]*(:[A-Z]{1,3}[1-9][0-9]*)?$/;
const SLIDE_PART_NAME = /^ppt\/slides\/slide([1-9][0-9]*)\.xml$/;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const DOCX_PART_NAME = 'word/document.xml';

function fail(reason: string): ArtifactLocatorValidation {
  return { ok: false, reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * ppt/slides/slide7.xml → 6，即 ppt_edit 的 slide_index（文件序号 - 1）。
 *
 * 这是 slidePartName 到写入坐标的唯一换算入口。displayIndex 永远不参与这个推导：
 * 用户看到的第 2 页完全可能指向 slide7.xml。
 */
export function slideIndexFromPartName(slidePartName: string): number | null {
  const matched = SLIDE_PART_NAME.exec(slidePartName);
  if (!matched) return null;
  return Number(matched[1]) - 1;
}

// Diagnostics used when the validator rejects malformed input.
const artifactLocatorDiagnostic = {
  zh: {
    missingPath: 'artifact.filePath 缺失',
    pathIsUrl: (filePath: string) => `artifact.filePath 是 URL，不可编辑：${filePath}`,
    relativePath: (filePath: string) => `artifact.filePath 不是绝对路径：${filePath}`,
    nonlocalPath: (filePath: string) => `artifact.filePath 不是本地路径：${filePath}`,
    targetNotObject: 'target 不是对象',
    wrongTargetKind: (kind: string, expectedKind: string) => `target.kind=${kind} 与产物 kind 不匹配（应为 ${expectedKind}）`,
    missingSheetName: 'sheet-range 缺少 sheetName',
    badRange: (a1: string) => `sheet-range 的 a1 非法：${a1}`,
    badDisplayIndex: 'ppt-slide 的 displayIndex 非法',
    missingRelationship: 'ppt-slide 缺少 relationshipId',
    badSlidePart: (slidePartName: string) => `ppt-slide 的 slidePartName 非法：${slidePartName}`,
    missingSlideFingerprint: 'ppt-slide 缺少 textFingerprint',
    badDocumentPart: (partName: string) => `docx-paragraph 的 partName 非法：${partName}`,
    badParagraphIndex: 'docx-paragraph 的 paragraphIndex 非法',
    missingParagraphFingerprint: 'docx-paragraph 缺少 textFingerprint',
    badAdjacentFingerprint: (key: string) => `docx-paragraph 的 ${key} 非法`,
    notObject: 'locator 不是对象',
    badVersion: (version: string) => `locator.version 不是 1：${version}`,
    artifactNotObject: 'locator.artifact 不是对象',
    badArtifactKind: (kind: string) => `artifact.kind 非法：${kind}`,
    missingRevision: 'artifact.revision 缺失',
    badAlgorithm: (algorithm: string) => `revision.algorithm 非法：${algorithm}`,
    badRevisionValue: 'revision.value 不是 64 位 sha256 十六进制',
    missingDisplay: 'locator.display 缺失',
    missingDisplayLabel: 'display.label 缺失',
    badExcerpt: 'display.excerpt 非法',
  },
};

/**
 * 公共不变量 1：filePath 必须解析为本地源文件。
 *
 * 三道检查各有各的猎物，不是冗余的同义反复：
 * - `scheme://` 拦 http/https/file——它们同时也不以 `/` 开头，所以这道主要给准确报错；
 * - 非 `/` 开头拦相对路径；
 * - **`//` 开头拦 protocol-relative URL**（`//evil.com/a.xlsx`）——它以 `/` 开头、又没有
 *   scheme，前两道都放行。这一条是写测试时用变异验证撞出来的真洞，不是凑数。
 */
function validateLocalFilePath(filePath: unknown): string | null {
  if (!nonEmptyString(filePath)) return artifactLocatorDiagnostic.zh.missingPath;
  if (URL_SCHEME.test(filePath)) return artifactLocatorDiagnostic.zh.pathIsUrl(filePath);
  if (!filePath.startsWith('/')) return artifactLocatorDiagnostic.zh.relativePath(filePath);
  if (filePath.startsWith('//')) return artifactLocatorDiagnostic.zh.nonlocalPath(filePath);
  return null;
}

function validateTarget(target: unknown, expectedKind: ArtifactLocatorTarget['kind']): string | null {
  if (!isRecord(target)) return artifactLocatorDiagnostic.zh.targetNotObject;
  if (target.kind !== expectedKind) {
    return artifactLocatorDiagnostic.zh.wrongTargetKind(String(target.kind), expectedKind);
  }

  switch (expectedKind) {
    case 'sheet-range': {
      if (!nonEmptyString(target.sheetName)) return artifactLocatorDiagnostic.zh.missingSheetName;
      if (!nonEmptyString(target.a1) || !A1_REF.test(target.a1)) {
        return artifactLocatorDiagnostic.zh.badRange(String(target.a1));
      }
      return null;
    }
    case 'ppt-slide': {
      if (!isIndex(target.displayIndex)) return artifactLocatorDiagnostic.zh.badDisplayIndex;
      if (!nonEmptyString(target.relationshipId)) return artifactLocatorDiagnostic.zh.missingRelationship;
      if (!nonEmptyString(target.slidePartName) || slideIndexFromPartName(target.slidePartName) === null) {
        return artifactLocatorDiagnostic.zh.badSlidePart(String(target.slidePartName));
      }
      if (typeof target.textFingerprint !== 'string') return artifactLocatorDiagnostic.zh.missingSlideFingerprint;
      return null;
    }
    case 'docx-paragraph': {
      if (target.partName !== DOCX_PART_NAME) {
        return artifactLocatorDiagnostic.zh.badDocumentPart(String(target.partName));
      }
      if (!isIndex(target.paragraphIndex)) return artifactLocatorDiagnostic.zh.badParagraphIndex;
      if (typeof target.textFingerprint !== 'string') return artifactLocatorDiagnostic.zh.missingParagraphFingerprint;
      for (const key of ['previousTextFingerprint', 'nextTextFingerprint'] as const) {
        if (target[key] !== undefined && typeof target[key] !== 'string') {
          return artifactLocatorDiagnostic.zh.badAdjacentFingerprint(key);
        }
      }
      return null;
    }
  }
}

/**
 * 运行时校验 locator。**这是安全边界**——renderer 的判断不算数（web 侧 envelope.context
 * 是 passthrough 后直接 cast 的，见 agentBodySchemas.ts），host 必须自己再验一遍。
 *
 * 任一项不合法一律 fail-closed，不做 best-effort 修补：宁可让用户重新点一次，
 * 也不拿一个半信半疑的坐标去改人家的文档。
 */
export function validateArtifactLocatorV1(input: unknown): ArtifactLocatorValidation {
  if (!isRecord(input)) return fail(artifactLocatorDiagnostic.zh.notObject);
  if (input.version !== 1) return fail(artifactLocatorDiagnostic.zh.badVersion(String(input.version)));

  const artifact = input.artifact;
  if (!isRecord(artifact)) return fail(artifactLocatorDiagnostic.zh.artifactNotObject);

  const kind = artifact.kind;
  if (typeof kind !== 'string' || !(kind in TARGET_KIND_BY_ARTIFACT)) {
    return fail(artifactLocatorDiagnostic.zh.badArtifactKind(String(kind)));
  }
  const artifactKind = kind as ArtifactKind;

  const pathError = validateLocalFilePath(artifact.filePath);
  if (pathError) return fail(pathError);

  const revision = artifact.revision;
  if (!isRecord(revision)) return fail(artifactLocatorDiagnostic.zh.missingRevision);
  if (revision.algorithm !== 'sha256') return fail(artifactLocatorDiagnostic.zh.badAlgorithm(String(revision.algorithm)));
  if (typeof revision.value !== 'string' || !SHA256_HEX.test(revision.value)) {
    return fail(artifactLocatorDiagnostic.zh.badRevisionValue);
  }

  const targetError = validateTarget(input.target, TARGET_KIND_BY_ARTIFACT[artifactKind]);
  if (targetError) return fail(targetError);

  const display = input.display;
  if (!isRecord(display)) return fail(artifactLocatorDiagnostic.zh.missingDisplay);
  if (!nonEmptyString(display.label)) return fail(artifactLocatorDiagnostic.zh.missingDisplayLabel);
  if (display.excerpt !== undefined && typeof display.excerpt !== 'string') {
    return fail(artifactLocatorDiagnostic.zh.badExcerpt);
  }

  return { ok: true, locator: input as unknown as ArtifactLocatorV1 };
}
