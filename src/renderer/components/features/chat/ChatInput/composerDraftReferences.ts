import type {
  ConversationArtifactReference,
  ConversationSessionReference,
} from '@shared/contract/conversationEnvelope';

export interface ComposerDraftReferences {
  sessions?: ConversationSessionReference[];
  artifacts?: ConversationArtifactReference[];
}

export function hasDraftReferences(references?: ComposerDraftReferences): boolean {
  return Boolean(references?.sessions?.length || references?.artifacts?.length);
}

export function sameDraftReferences(a?: ComposerDraftReferences, b?: ComposerDraftReferences): boolean {
  return JSON.stringify(a?.sessions ?? []) === JSON.stringify(b?.sessions ?? [])
    && JSON.stringify(a?.artifacts ?? []) === JSON.stringify(b?.artifacts ?? []);
}

export function readDraftReferences(value: unknown): ComposerDraftReferences | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { sessions, artifacts } = value as ComposerDraftReferences;
  const references = {
    sessions: Array.isArray(sessions) ? sessions.filter((ref) => ref
      && typeof ref.id === 'string' && typeof ref.title === 'string') : [],
    artifacts: Array.isArray(artifacts) ? artifacts.filter((ref) => ref
      && typeof ref.id === 'string' && typeof ref.name === 'string' && typeof ref.sessionId === 'string') : [],
  };
  return hasDraftReferences(references) ? references : undefined;
}
