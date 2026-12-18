import { defaultLanguage, type Language } from '../i18n';
import { TODO_EVIDENCE_LABELS } from '../i18n/rendererUtilsCopy';

export type TodoEvidence = 'probe' | 'claimed' | 'user';

// ponytail: 还没有写入方把 evidence / evidenceRefs 放进 TaskStep。有记录要等计划服务接上探针后再出现。
export function todoEvidenceOf(metadata?: Record<string, unknown>): TodoEvidence {
  const raw = metadata?.evidence;
  if (raw === 'probe' || raw === 'user' || raw === 'claimed') return raw;
  const refs = metadata?.evidenceRefs;
  if (Array.isArray(refs) && refs.length > 0) return 'probe';
  return 'claimed';
}

export function todoEvidenceLabel(evidence: TodoEvidence, language: Language = defaultLanguage): string {
  return TODO_EVIDENCE_LABELS[language][evidence];
}
