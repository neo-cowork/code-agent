// HTTP 响应 JSON 的字段读取，以及抽取/转写端点结果的归一化（从 httpTransport 原样拆出，行为不变）：
// 服务端返回体不可信，逐字段读、缺省补齐，渲染层拿到的始终是 CommandBridgeAPI 声明的结果形状。
import type { ElectronAPI as CommandBridgeAPI } from '../../shared/ipc';
import { SPEECH_FAILURE_REASONS } from '../../shared/contract/speech';
import type { SpeechFailureDetail, SpeechMissingComponent } from '../../shared/contract/speech';

type ExtractPdfResult = Awaited<ReturnType<CommandBridgeAPI['extractPdfText']>>;
type ExtractExcelTextResult = Awaited<ReturnType<CommandBridgeAPI['extractExcelText']>>;
type ExtractExcelJsonResult = Awaited<ReturnType<CommandBridgeAPI['extractExcelJson']>>;
type ExtractDocxHtmlResult = Awaited<ReturnType<CommandBridgeAPI['extractDocxHtml']>>;
type TranscribeSpeechResult = Awaited<ReturnType<CommandBridgeAPI['transcribeSpeech']>>;

export function isRecord(data: unknown): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null && !Array.isArray(data);
}

export function getStringField(data: unknown, field: string): string | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  const value = data[field];
  return typeof value === 'string' ? value : undefined;
}

export function getNumberField(data: unknown, field: string): number | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  const value = data[field];
  return typeof value === 'number' ? value : undefined;
}

function normalizeUnknownRows(value: unknown): unknown[][] {
  return Array.isArray(value)
    ? value.filter((row): row is unknown[] => Array.isArray(row)).map((row) => [...row])
    : [];
}

function normalizeSheetRangeStart(value: unknown): { row: number; column: number } | undefined {
  if (!isRecord(value)) return undefined;
  const row = getNumberField(value, 'row');
  const column = getNumberField(value, 'column');
  if (
    row === undefined
    || column === undefined
    || !Number.isInteger(row)
    || !Number.isInteger(column)
    || row < 0
    || column < 0
    || (row === 0 && column === 0)
  ) {
    return undefined;
  }
  return { row, column };
}

export function normalizePdfResult(value: unknown): ExtractPdfResult {
  return {
    text: getStringField(value, 'text') ?? '',
    pageCount: getNumberField(value, 'pageCount') ?? 0,
  };
}

export function normalizeExcelTextResult(value: unknown): ExtractExcelTextResult {
  return {
    text: getStringField(value, 'text') ?? '',
    sheetCount: getNumberField(value, 'sheetCount') ?? 0,
    rowCount: getNumberField(value, 'rowCount') ?? 0,
  };
}

export function normalizeExcelJsonResult(value: unknown): ExtractExcelJsonResult {
  if (!isRecord(value) || !Array.isArray(value.sheets)) {
    return null;
  }

  const sheets = value.sheets
    .filter((sheet): sheet is Record<string, unknown> => isRecord(sheet))
    .map((sheet) => {
      const rows = normalizeUnknownRows(sheet.rows);
      const rangeStart = normalizeSheetRangeStart(sheet.rangeStart);
      return {
        name: getStringField(sheet, 'name') ?? '',
        headers: Array.isArray(sheet.headers)
          ? sheet.headers.filter((item): item is string => typeof item === 'string')
          : [],
        rows,
        rowCount: getNumberField(sheet, 'rowCount') ?? rows.length,
        ...(rangeStart ? { rangeStart } : {}),
        ...(typeof sheet.headerless === 'boolean' ? { headerless: sheet.headerless } : {}),
      };
    });

  return {
    sheets,
    sheetCount: getNumberField(value, 'sheetCount') ?? sheets.length,
  };
}

export function normalizeDocxHtmlResult(value: unknown): ExtractDocxHtmlResult {
  if (!isRecord(value)) {
    return null;
  }

  const paragraphs = Array.isArray(value.paragraphs)
    ? value.paragraphs
        .filter((paragraph): paragraph is Record<string, unknown> => isRecord(paragraph))
        .map((paragraph) => ({
          index: getNumberField(paragraph, 'index') ?? 0,
          type: getStringField(paragraph, 'type') ?? 'paragraph',
          text: getStringField(paragraph, 'text') ?? '',
          level: getNumberField(paragraph, 'level'),
          textFingerprint: getStringField(paragraph, 'textFingerprint') ?? '',
          previousTextFingerprint: getStringField(paragraph, 'previousTextFingerprint'),
          nextTextFingerprint: getStringField(paragraph, 'nextTextFingerprint'),
        }))
    : [];

  return {
    html: getStringField(value, 'html') ?? '',
    paragraphs,
    text: getStringField(value, 'text') ?? '',
    wordCount: getNumberField(value, 'wordCount') ?? 0,
  };
}

const SPEECH_MISSING_COMPONENTS: readonly SpeechMissingComponent[] = ['ffmpeg', 'transcription-program', 'speech-model'];

function getSpeechMissingComponent(value: unknown): SpeechMissingComponent | undefined {
  const field = getStringField(value, 'missingComponent');
  return SPEECH_MISSING_COMPONENTS.find((component) => component === field);
}

/** 只放行约定内的原因码与标量占位符，别把任意对象带进界面文案。 */
function getSpeechFailureDetail(value: Record<string, unknown>): SpeechFailureDetail | undefined {
  const failure = value.failure;
  if (!isRecord(failure)) return undefined;
  const reason = SPEECH_FAILURE_REASONS.find((candidate) => candidate === failure.reason);
  if (!reason) return undefined;
  const params: Record<string, string | number> = {};
  if (isRecord(failure.params)) {
    for (const [key, param] of Object.entries(failure.params)) {
      if (typeof param === 'string' || typeof param === 'number') params[key] = param;
    }
  }
  return { reason, params };
}

export function normalizeTranscribeResult(value: unknown): TranscribeSpeechResult {
  if (!isRecord(value)) {
    return { success: false, error: 'HTTP transport: transcribe not available' };
  }

  return {
    success: value.success === true,
    text: getStringField(value, 'text'),
    error: getStringField(value, 'error'),
    code: getStringField(value, 'code'),
    missingComponent: getSpeechMissingComponent(value),
    missingCredential: value.missingCredential === 'groq' ? 'groq' : undefined,
    failure: getSpeechFailureDetail(value),
    recoverable: typeof value.recoverable === 'boolean' ? value.recoverable : undefined,
    hallucination: typeof value.hallucination === 'boolean' ? value.hallucination : undefined,
    engine: getStringField(value, 'engine') as TranscribeSpeechResult['engine'],
    language: getStringField(value, 'language'),
    model: getStringField(value, 'model'),
    durationMs: getNumberField(value, 'durationMs'),
    audioPath: getStringField(value, 'audioPath'),
  };
}
