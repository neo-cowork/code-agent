import type { Language } from './index';

interface StoreErrorCopy {
  skillStore: {
    loadMountedFailed: string;
    loadAvailableFailed: string;
    skillNotFound: (skillName: string) => string;
    mountFailed: string;
    unmountFailed: string;
  };
  bridgeError: string;
  persistenceFallbackWarning: string;
  tagNoProjectBound: string;
}

const ZH_COPY: StoreErrorCopy = {
  skillStore: {
    loadMountedFailed: '加载挂载列表失败',
    loadAvailableFailed: '加载可用 skills 失败',
    skillNotFound: (skillName) => `未找到 Skill：${skillName}`,
    mountFailed: '挂载失败',
    unmountFailed: '卸载失败',
  },
  bridgeError: '桥接服务返回错误',
  persistenceFallbackWarning: '历史持久化不可用，当前只会话内有效。',
  tagNoProjectBound: '当前会话还没有绑定项目，先在项目会话里使用 @neo。',
};

const EN_COPY: StoreErrorCopy = {
  skillStore: {
    loadMountedFailed: 'Failed to load mounted skills',
    loadAvailableFailed: 'Failed to load available skills',
    skillNotFound: (skillName) => `Skill not found: ${skillName}`,
    mountFailed: 'Failed to mount skill',
    unmountFailed: 'Failed to unmount skill',
  },
  bridgeError: 'Local bridge service returned an error',
  persistenceFallbackWarning: 'History persistence is unavailable; changes apply to this session only.',
  tagNoProjectBound: 'This conversation is not linked to a project yet. Use @neo inside a project conversation first.',
};

export function getStoreErrorCopy(language: Language): StoreErrorCopy {
  return language === 'en' ? EN_COPY : ZH_COPY;
}
