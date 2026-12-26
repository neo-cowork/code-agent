import type { Language } from './index';

export const projectSpaceFallbackCopy: Record<Language, {
  untitledSession: string;
  untitledArtifact: string;
}> = {
  zh: {
    untitledSession: '未命名会话',
    untitledArtifact: '未命名产物',
  },
  en: {
    untitledSession: 'Untitled session',
    untitledArtifact: 'Untitled artifact',
  },
};
