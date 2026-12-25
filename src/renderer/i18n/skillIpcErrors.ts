import { SKILL_FOLDER_TRUST_ERROR_MARKER } from '@shared/i18n/skillFolderTrustMarker';
import type { Language } from './index';

interface SkillIpcErrorCopy {
  folderTrustWithPath: (dir: string) => string;
  folderTrustGeneric: string;
}

const FOLDER_TRUST_PATH_RE = new RegExp(
  `${SKILL_FOLDER_TRUST_ERROR_MARKER}，无法为其配置技能：(.+?)。先在该目录打开会话并信任此项目。`,
);

const SKILL_IPC_ERROR_COPY: Record<Language, SkillIpcErrorCopy> = {
  zh: {
    folderTrustWithPath: (dir) =>
      `${SKILL_FOLDER_TRUST_ERROR_MARKER}，无法为其配置技能：${dir}。先在该目录打开会话并信任此项目。`,
    folderTrustGeneric: `${SKILL_FOLDER_TRUST_ERROR_MARKER}。先在该目录打开会话并信任此项目。`,
  },
  en: {
    folderTrustWithPath: (dir) =>
      `This folder is not trusted, so skills cannot be configured for it: ${dir}. Open a session in this folder and trust the project first.`,
    folderTrustGeneric:
      'This folder is not trusted yet. Open a session in this folder and trust the project first.',
  },
};

export function localizeSkillIpcErrorMessage(message: string, language: Language): string {
  if (language === 'zh' || !message.includes(SKILL_FOLDER_TRUST_ERROR_MARKER)) {
    return message;
  }
  const match = message.match(FOLDER_TRUST_PATH_RE);
  if (match?.[1]) {
    return SKILL_IPC_ERROR_COPY.en.folderTrustWithPath(match[1]);
  }
  return SKILL_IPC_ERROR_COPY.en.folderTrustGeneric;
}
