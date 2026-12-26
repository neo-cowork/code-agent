import { IPC_DOMAINS } from '@shared/ipc/domains';
import { defaultLanguage, type Language } from '../i18n';
import { interpolatePlural } from '../i18n/interpolate';
import { activityContextCopy, type ActivityContextCopy } from '../i18n/workbenchSurfaceCopy';
import ipcService from './ipcService';

export type ActivityContextSourceKind =
  | 'automatic_background'
  | 'manual_capture'
  | 'meeting_audio'
  | 'screenshot_analysis'
  | 'unknown';

export interface ActivityContextSourcePreview {
  kind: ActivityContextSourceKind;
  label: string;
  summary: string;
}

export interface ActivityContextPreview {
  capturedAtMs?: number | null;
  status: 'ready' | 'empty';
  recentContextSummary: string;
  agentInjectionPreview: string;
  sources: ActivityContextSourcePreview[];
  evidence: string[];
}

type RawRecord = Record<string, unknown>;

const LOCAL_PATH_RE = /(?:\/Users\/[^\s'"`，。；、)）\]}]+|[A-Za-z]:\\[^\s'"`，。；、)）\]}]+)/g;
const SCREENSHOT_NAME_RE = /\b(?:collector|native_screenshot|screenshot|screen)[-_]?\d+\.(?:png|jpe?g|webp)\b/gi;

function asRecord(value: unknown): RawRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as RawRecord
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).filter((item): item is string => Boolean(item));
}

function compactText(value: string, maxChars = 240): string {
  const normalized = redactActivityEvidence(value).replace(/\s+/g, ' ').trim();
  return normalized.length <= maxChars ? normalized : `${normalized.slice(0, maxChars - 1)}…`;
}

export function redactActivityEvidence(value: string): string {
  return value
    .replace(LOCAL_PATH_RE, '[local path hidden]')
    .replace(SCREENSHOT_NAME_RE, '[screenshot hidden]')
    .trim();
}

function firstText(record: RawRecord, keys: string[]): string | null {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value) return redactActivityEvidence(value);
  }
  return null;
}

function normalizeSourceKind(value: unknown): ActivityContextSourceKind {
  const raw = asString(value)?.toLowerCase().replace(/[-\s]/g, '_') || '';
  if (['automatic_background', 'auto_background', 'background', 'collector', 'openchronicle'].includes(raw)) {
    return 'automatic_background';
  }
  if (['manual_capture', 'manual', 'user_capture', 'native_desktop', 'tauri_native_desktop'].includes(raw)) {
    return 'manual_capture';
  }
  if (['meeting_audio', 'audio', 'audio_segment', 'transcript', 'meeting'].includes(raw)) {
    return 'meeting_audio';
  }
  if (['screenshot_analysis', 'screenshot', 'vision', 'visual_analysis', 'screen_analysis'].includes(raw)) {
    return 'screenshot_analysis';
  }
  return 'unknown';
}

type SourceLabels = Record<ActivityContextSourceKind, string>;

function inferSources(
  record: RawRecord,
  labels: SourceLabels,
  copy: ActivityContextCopy,
): ActivityContextSourcePreview[] {
  const explicit = Array.isArray(record.sources) ? record.sources : [];
  const fromExplicit = explicit
    .map((item) => {
      if (typeof item === 'string') {
        const kind = normalizeSourceKind(item);
        return { kind, label: labels[kind], summary: labels[kind] };
      }
      const source = asRecord(item);
      if (!source) return null;
      const kind = normalizeSourceKind(source.kind || source.type || source.source);
      const status = asString(source.status);
      const text = asString(source.text);
      const items = Array.isArray(source.items) ? source.items : [];
      return {
        kind,
        label: asString(source.label) || labels[kind],
        summary: compactText(
          asString(source.summary) ||
          asString(source.detail) ||
          text ||
          (status === 'unavailable' ? asString(source.unavailableReason) : null) ||
          interpolatePlural(copy.contextItemsCount, items.length)
        ),
      };
    })
    .filter((item): item is ActivityContextSourcePreview => Boolean(item));

  const inferred: ActivityContextSourcePreview[] = [...fromExplicit];
  const pushIfMissing = (kind: ActivityContextSourceKind, summary: string) => {
    if (!inferred.some((item) => item.kind === kind)) {
      inferred.push({ kind, label: labels[kind], summary });
    }
  };

  if (record.background || record.desktopActivity || record.activitySummary || record.recentContextSummary) {
    pushIfMissing('automatic_background', copy.inferredSummary.automatic_background);
  }
  if (record.manualCapture || record.captureSummary) {
    pushIfMissing('manual_capture', copy.inferredSummary.manual_capture);
  }
  if (record.meetingAudio || record.audioSummary || record.transcriptSummary || record.audioSegments) {
    pushIfMissing('meeting_audio', copy.inferredSummary.meeting_audio);
  }
  if (record.screenshotAnalysis || record.visualSummary || record.analyzeText || record.visionSummary) {
    pushIfMissing('screenshot_analysis', copy.inferredSummary.screenshot_analysis);
  }

  return inferred.length > 0
    ? inferred
    : [{ kind: 'unknown', label: labels.unknown, summary: copy.unknownSourceSummary }];
}

function summarizeActivitySource(source: RawRecord, labels: SourceLabels): string | null {
  const kind = normalizeSourceKind(source.kind || source.type || source.source);
  const label = labels[kind];
  const text = asString(source.text);
  if (text) return `${label}: ${compactText(text)}`;

  const items = Array.isArray(source.items) ? source.items : [];
  const itemTexts = items
    .map(asRecord)
    .filter((item): item is RawRecord => Boolean(item))
    .map((item) => firstText(item, ['summary', 'text', 'title', 'windowTitle', 'appName']))
    .filter((item): item is string => Boolean(item))
    .slice(0, 3);

  if (itemTexts.length > 0) return `${label}: ${itemTexts.map((item) => compactText(item, 96)).join(' / ')}`;

  const unavailableReason = asString(source.unavailableReason);
  if (unavailableReason) return `${label}: ${compactText(unavailableReason)}`;
  return null;
}

function extractEvidence(value: unknown): string[] {
  const direct = asStringArray(value);
  if (direct.length > 0) return direct;
  if (!Array.isArray(value)) return [];

  return value
    .map(asRecord)
    .filter((item): item is RawRecord => Boolean(item))
    .map((item) => {
      const label = asString(item.label);
      const id = asString(item.id);
      const kind = asString(item.kind);
      const path = asString(item.path);
      return [kind, label || id, path].filter(Boolean).join(': ');
    })
    .filter(Boolean);
}

// sourceLabels：来源名按界面语言传入（设置页传语言包里的说法）；不传时使用对应语言的默认来源名。
export function normalizeActivityContextResponse(
  input: unknown,
  sourceLabels?: SourceLabels,
  language: Language = defaultLanguage,
): ActivityContextPreview {
  const copy = activityContextCopy[language];
  const resolvedSourceLabels = sourceLabels ?? copy.sourceLabels;
  const root = asRecord(input);
  const data = asRecord(root?.data) || root;
  if (!data) {
    return {
      status: 'empty',
      recentContextSummary: copy.noScreenContext,
      agentInjectionPreview: copy.noInjectionContent,
      sources: [],
      evidence: [],
    };
  }

  const rawRecentSummary = firstText(data, [
    'recentContextPreview',
    'recentContextSummary',
    'summary',
    'activitySummary',
    'contextSummary',
  ]) || (
    Array.isArray(data.sources)
      ? data.sources
          .map(asRecord)
          .filter((item): item is RawRecord => Boolean(item))
          .filter((item) => asString(item.status) !== 'unavailable')
          .map((item) => summarizeActivitySource(item, resolvedSourceLabels))
          .filter((item): item is string => Boolean(item))
          .slice(0, 4)
          .join('\n')
      : ''
  );
  const hasRecentContext = Boolean(rawRecentSummary);
  const recentContextSummary = hasRecentContext ? rawRecentSummary : copy.noScreenContext;

  const rawAgentInjection = firstText(data, [
    'agentInjectionPreview',
    'injectionPreview',
    'contextBlock',
    'agentContext',
    'promptPreview',
  ]);
  const hasAgentInjection = Boolean(rawAgentInjection);
  const agentInjectionPreview = rawAgentInjection || (
    hasRecentContext
      ? recentContextSummary
      : copy.noBackendInjectionContent
  );

  const rawEvidence = [
    ...asStringArray(data.evidence),
    ...asStringArray(data.evidenceSummary),
    ...asStringArray(data.evidenceSummaries),
    ...extractEvidence(data.evidenceRefs),
  ];

  const evidence = rawEvidence
    .map(redactActivityEvidence)
    .filter(Boolean)
    .slice(0, 4);

  return {
    capturedAtMs: asNumber(data.capturedAtMs) || asNumber(data.generatedAtMs) || asNumber(data.updatedAtMs),
    status: !hasRecentContext && !hasAgentInjection ? 'empty' : 'ready',
    recentContextSummary,
    agentInjectionPreview,
    sources: inferSources(data, resolvedSourceLabels, copy),
    evidence,
  };
}

export async function getCurrentActivityContext(
  sourceLabels?: SourceLabels,
  language: Language = defaultLanguage,
): Promise<ActivityContextPreview> {
  const result = await ipcService.invokeDomain<unknown>(IPC_DOMAINS.ACTIVITY, 'getCurrentContext');
  return normalizeActivityContextResponse(result, sourceLabels, language);
}
