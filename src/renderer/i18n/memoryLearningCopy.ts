import type { Language } from './index';

interface MemoryLearningCopy {
  categories: Record<'about_me' | 'preference' | 'frequent_info' | 'learned', string>;
  types: Record<
    'code_style' | 'pattern' | 'preference' | 'error_solution' | 'project_rule' | 'memory_store',
    string
  >;
  toasts: {
    remembered: (preview: string) => string;
    confirmedSaved: string;
    skipped: string;
    respondFailed: string;
  };
}

const ZH_COPY: MemoryLearningCopy = {
  categories: {
    about_me: '关于我',
    preference: '偏好',
    frequent_info: '常用信息',
    learned: '经验',
  },
  types: {
    code_style: '代码风格',
    pattern: '模式',
    preference: '偏好',
    error_solution: '错误解决方案',
    project_rule: '项目规则',
    memory_store: '记忆存储',
  },
  toasts: {
    remembered: (preview) => `我记住了: ${preview}`,
    confirmedSaved: '已确认并保存',
    skipped: '已跳过',
    respondFailed: '响应失败',
  },
};

const EN_COPY: MemoryLearningCopy = {
  categories: {
    about_me: 'About me',
    preference: 'Preference',
    frequent_info: 'Frequent info',
    learned: 'Experience',
  },
  types: {
    code_style: 'Code style',
    pattern: 'Pattern',
    preference: 'Preference',
    error_solution: 'Error solution',
    project_rule: 'Project rule',
    memory_store: 'Memory store',
  },
  toasts: {
    remembered: (preview) => `Remembered: ${preview}`,
    confirmedSaved: 'Confirmed and saved',
    skipped: 'Skipped',
    respondFailed: 'Failed to respond',
  },
};

export function getMemoryLearningCopy(language: Language): MemoryLearningCopy {
  return language === 'en' ? EN_COPY : ZH_COPY;
}
