// @vitest-environment jsdom
// N-FIX-UI-ENGLISH-JARGON-SWEEP-MEMORY-SETTINGS：设置 → 记忆 与模型页记忆整理模型
// 生产组件渲染不出现 Light Memory / INDEX.md / Knowledge Inbox / DB 记忆 / 落卡 / 暴露给 agent。

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { AppSettings, TaskModelStrategySettings } from '../../../src/shared/contract';
import { DEFAULT_MODELS } from '../../../src/shared/constants';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import type {
  LightMemoryHealthReport,
  MemoryAuditPayload,
} from '../../../src/renderer/components/features/settings/tabs/memoryAuditClient';

let currentAuditPayload: MemoryAuditPayload = {
  projectPath: '/repo/demo',
  sessionId: 'session-plain-words',
  lightFiles: [],
  lightStats: {
    totalFiles: 0,
    byType: {},
    sessionStats: null,
    recentConversations: [],
  },
  databaseMemories: [],
  seedCandidates: [],
};

const emptyAuditPayload: MemoryAuditPayload = currentAuditPayload;

vi.mock('../../../src/renderer/services/ipcService', () => {
  const invoke = vi.fn(async (_channel: string, request?: { action?: string }) => {
    if (request?.action === 'memoryAudit') {
      return { success: true, data: currentAuditPayload };
    }
    return null;
  });
  const invokeDomain = vi.fn(async (_domain: string, action: string) => {
    if (action === 'memoryAudit') {
      return currentAuditPayload;
    }
    return null;
  });
  return {
    invokeDomain,
    default: {
      invoke,
      invokeDomain,
      on: vi.fn(() => () => {}),
      isAvailable: () => true,
    },
  };
});

import { LightMemoryHealthPanel } from '../../../src/renderer/components/features/settings/tabs/MemoryDiagnosticsSections';
import { KnowledgeInboxSection } from '../../../src/renderer/components/features/settings/tabs/KnowledgeInboxSection';
import { TaskStrategySettingsPanel } from '../../../src/renderer/components/features/settings/tabs/TaskStrategySettingsPanel';

const FORBIDDEN_JARGON = [
  'Light Memory',
  'INDEX.md',
  'Knowledge Inbox',
  'DB 记忆',
  '落卡',
  '暴露给 agent',
] as const;

const strategy: TaskModelStrategySettings = {
  mode: 'auto',
  defaultProfile: 'main',
  profiles: {
    fast: { provider: 'zhipu', model: DEFAULT_MODELS.quick, reasoningEffort: 'low', maxTokens: 4096 },
    main: { provider: 'xiaomi', model: DEFAULT_MODELS.chat, reasoningEffort: 'medium', maxTokens: 16384 },
    deep: { provider: 'deepseek', model: DEFAULT_MODELS.reasoning, reasoningEffort: 'high', maxTokens: 32768 },
    vision: { provider: 'xiaomi', model: DEFAULT_MODELS.vision, reasoningEffort: 'medium', maxTokens: 4096 },
  },
  fallback: {
    enabled: true,
    preferSameProvider: true,
    allowCrossProvider: true,
  },
  rules: [],
};

function buildSettings(): AppSettings {
  return {
    models: {
      default: 'xiaomi',
      defaultProvider: 'xiaomi',
      providers: {
        xiaomi: { enabled: true, apiKeyConfigured: true },
        zhipu: { enabled: true, apiKeyConfigured: true },
        deepseek: { enabled: true, apiKeyConfigured: true },
      },
      routing: {
        code: { provider: 'xiaomi', model: DEFAULT_MODELS.code },
        vision: { provider: 'xiaomi', model: DEFAULT_MODELS.vision },
        fast: { provider: 'zhipu', model: DEFAULT_MODELS.quick },
        gui: { provider: 'xiaomi', model: DEFAULT_MODELS.vision },
      },
      taskStrategy: strategy,
    },
  } as unknown as AppSettings;
}

const unhealthyReport: LightMemoryHealthReport = {
  totalFiles: 3,
  indexExists: false,
  indexLineCount: 240,
  indexTooLong: true,
  missingInIndex: [],
  orphanInIndex: [],
  invalidFrontmatter: [],
  unreadableFiles: [],
  duplicateNames: [],
  duplicateDescriptions: [],
};

const consistentReport: LightMemoryHealthReport = {
  totalFiles: 3,
  indexExists: true,
  indexLineCount: 12,
  indexTooLong: false,
  missingInIndex: [],
  orphanInIndex: [],
  invalidFrontmatter: [],
  unreadableFiles: [],
  duplicateNames: [],
  duplicateDescriptions: [],
};

beforeEach(() => {
  currentAuditPayload = emptyAuditPayload;
  useAppStore.setState({ language: 'zh', workingDirectory: '/repo/demo' });
  useSessionStore.setState({ currentSessionId: 'session-plain-words' });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('Settings -> Memory & Models plain words (zh + en)', () => {
  it.each(['zh', 'en'] as const)(
    'renders LightMemoryHealthPanel, KnowledgeInboxSection, and TaskStrategySettingsPanel in %s without internal jargon',
    async (language) => {
      useAppStore.setState({ language });
      const settings = buildSettings();

      const { container } = render(
        <div>
          <LightMemoryHealthPanel
            health={unhealthyReport}
            rebuildResult={null}
            isLoading={false}
            isRebuilding={false}
            onRebuild={vi.fn()}
          />
          <LightMemoryHealthPanel
            health={consistentReport}
            rebuildResult={null}
            isLoading={false}
            isRebuilding={false}
            onRebuild={vi.fn()}
          />
          <KnowledgeInboxSection />
          <TaskStrategySettingsPanel
            settings={settings}
            providerConfigs={settings.models.providers}
            defaultModel={{ provider: 'xiaomi', model: DEFAULT_MODELS.chat }}
            config={{ provider: 'xiaomi', model: DEFAULT_MODELS.chat }}
            strategy={strategy}
            onChange={vi.fn()}
            onMemoryRouteChange={vi.fn()}
          />
        </div>,
      );

      await waitFor(() => {
        expect(container.querySelector('.animate-pulse')).toBeNull();
      });

      const text = container.textContent ?? '';
      for (const word of FORBIDDEN_JARGON) {
        expect(text).not.toContain(word);
      }

      if (language === 'zh') {
        expect(text).toContain('记忆文件');
        expect(text).toContain('记忆目录缺失');
        expect(text).toContain('记忆目录过长（240 行）');
        expect(text).toContain('记忆目录与记忆文件一致。');
        expect(text).toContain('待确认知识');
        expect(text).toContain('暂时没有需要你确认的知识；刷新会重新读取记忆文件和最近会话。');
        expect(text).toContain('用于整理会话要点、复盘与合并记忆；未单独配置时跟随快速模型。');
      } else {
        expect(text).toContain('Memory files');
        expect(text).toContain('The memory index is missing');
        expect(text).toContain('The memory index is too long (240 lines)');
        expect(text).toContain('The memory index matches your memory files.');
        expect(text).toContain('Knowledge to review');
        expect(text).toContain('Nothing to review yet; refreshing re-reads your memory files and recent conversations.');
        expect(text).toContain('Used for conversation capture, review, and memory consolidation.');
      }
    },
  );

  it.each(['zh', 'en'] as const)(
    'renders KnowledgeInboxSection cards in %s without internal paths, project tags, session IDs, or markdown syntax',
    async (language) => {
      currentAuditPayload = {
        projectPath: '/Users/demo/private-repo',
        sessionId: 'sess_hidden_99',
        lightFiles: [],
        lightStats: {
          totalFiles: 0,
          byType: {},
          sessionStats: null,
          recentConversations: [
            '- **2026-12-15** [project:proj_3cc92377d064]: "Bill review" — flag items over 1000, user declined saving',
          ],
        },
        databaseMemories: [
          {
            id: 'mem-session-extracted',
            type: 'project_knowledge',
            category: 'flush_decision',
            content: 'Summarize weekly metrics before listing open risks',
            summary: 'Weekly metrics order',
            source: 'session_extracted',
            projectPath: '/Users/demo/private-repo',
            sessionId: 'sess_hidden_99',
            confidence: 0.9,
            accessCount: 0,
            createdAt: 1778664100000,
            updatedAt: 1778664100000,
            lastAccessedAt: null,
            metadata: {},
          },
        ],
        seedCandidates: [],
      };
      useAppStore.setState({ language });

      const { container } = render(<KnowledgeInboxSection />);

      await waitFor(() => {
        expect(container.querySelector('.animate-pulse')).toBeNull();
        expect(container.querySelectorAll('article')).toHaveLength(2);
      });

      const text = container.textContent ?? '';
      for (const forbidden of [
        'recent-conversations',
        '.code-agent',
        '[project:',
        'proj_',
        '**',
        '/Users/demo/private-repo',
        'sess_hidden_99',
      ]) {
        expect(text).not.toContain(forbidden);
      }

      expect(text).toContain('Bill review');
      expect(text).toContain(language === 'zh' ? '12月15日' : 'Dec 15');
      expect(text).toContain('flag items over 1000, user declined saving');
      if (language === 'zh') {
        expect(text).toContain('最近的对话');
        expect(text).toContain('帮 Neo 记住最近一次对话里的结论。');
        expect(text).not.toContain('未知时间');
      } else {
        expect(text).toContain('Recent conversation');
        expect(text).toContain('Helps Neo remember a takeaway from a recent conversation.');
        expect(text).not.toContain('Unknown time');
        expect(text).not.toMatch(/[\u4e00-\u9fff]/);
      }
    },
  );
});
