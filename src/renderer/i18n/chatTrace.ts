import type { SessionForkWorkspaceMode } from '@shared/contract/sessionFork';
import type { NeoWorkCardPhase } from '../components/features/chat/neoWorkCardPhase';
import type { ResearchPhase } from '../components/features/chat/ResearchProgress';
import type { PluralTemplates } from './interpolate';

interface ChatTraceCopy {
  generatingSrOnly: string;
  copySelection: string;
  streamingAria: string;
  blockedCapabilitiesTitle: string;
  compaction: {
    active: string;
    failed: string;
    freed: string;
    compacted: string;
  };
  todo: {
    expand: string;
    collapse: string;
    done: string;
    remaining: PluralTemplates;
    editHint: string;
  };
  expandable: {
    showMore: PluralTemplates;
    collapse: string;
  };
  turnPhase: {
    capabilitiesBlocked: PluralTemplates;
    capabilitiesInvoked: PluralTemplates;
  };
  workCardPhase: Record<NeoWorkCardPhase, string>;
  neoTag: {
    emptyDraft: string;
    emptyContinuation: string;
  };
  fork: {
    stillRunning: string;
    created: string;
    failed: string;
    workspaceModes: Record<SessionForkWorkspaceMode, string>;
  };
  workCardLoadFailed: string;
  researchProgress: {
    titlePrefix: string;
    autoTriggered: string;
    iteration: string;
    coverage: string;
    sourcesLabel: string;
    deepen: string;
    stop: string;
    phases: Record<ResearchPhase, string>;
    sources: Record<string, string>;
  };
  semanticResearch: {
    autoEnabled: string;
    intentLabel: string;
    confidenceLabel: string;
    intents: Record<string, string>;
    depths: Record<'quick' | 'standard' | 'deep', string>;
  };
  sessionDiff: {
    collapseTitle: string;
    expandTitle: string;
  };
}

export const chatTraceZh: ChatTraceCopy = {
  generatingSrOnly: '正在生成',
  copySelection: '复制选中文本',
  streamingAria: '生成中',
  blockedCapabilitiesTitle: '本轮选中的能力里有未生效项',
  compaction: {
    active: '正在压缩上下文',
    failed: '压缩失败',
    freed: '已释放 {tokens}',
    compacted: '上下文已压缩',
  },
  todo: {
    expand: '展开任务列表',
    collapse: '折叠任务列表',
    done: '完成',
    remaining: { one: '剩余 {count}', other: '剩余 {count}' },
    editHint: '只改你看到的这行，不会改 agent 的计划',
  },
  expandable: {
    showMore: { one: '展开更多 (共 {count} 行)', other: '展开更多 (共 {count} 行)' },
    collapse: '收起',
  },
  turnPhase: {
    capabilitiesBlocked: { one: '{count} 个能力未生效', other: '{count} 个能力未生效' },
    capabilitiesInvoked: { one: '{count} 个能力已调用', other: '{count} 个能力已调用' },
  },
  workCardPhase: {
    running: '运行中',
    needs_input: '待你确认',
    done: '已完成',
    failed: '失败',
    closed: '已结束',
  },
  neoTag: {
    emptyDraft: '写一下 Neo 要做什么。',
    emptyContinuation: '写一下要 Neo 接着做什么。',
  },
  fork: {
    stillRunning: '任务仍在运行，停止后才能创建分支',
    created: '已创建分支任务：{label}',
    failed: '创建分支失败: {error}',
    workspaceModes: {
      shared_current: '历史对话 + 当前文件',
      isolated_at_anchor: '历史对话 + 锚点文件',
    },
  },
  workCardLoadFailed: '加载 Neo work cards 失败',
  researchProgress: {
    titlePrefix: '深度研究 - {phase}',
    autoTriggered: '自动触发',
    iteration: '迭代 {current}/{max}',
    coverage: '覆盖度 {percent}%',
    sourcesLabel: '数据源:',
    deepen: '继续深入',
    stop: '停止研究',
    phases: {
      planning: '制定计划',
      researching: '执行研究',
      reporting: '生成报告',
      complete: '研究完成',
      error: '研究失败',
    },
    sources: {
      web_search: '网络搜索',
      WebSearch: '网络搜索',
      news_search: '新闻搜索',
      academic_search: '学术搜索',
      code_search: '代码搜索',
      documentation: '官方文档',
      mcp_deepwiki: 'DeepWiki',
      mcp_github: 'GitHub',
      local_codebase: '本地代码',
      memory_store: '记忆库',
    },
  },
  semanticResearch: {
    autoEnabled: '已自动启用深度研究',
    intentLabel: '意图: {intent}',
    confidenceLabel: '置信度: {percent}%',
    intents: {
      simple_lookup: '简单查询',
      factual_question: '事实问题',
      explanation: '解释说明',
      comparison: '对比研究',
      analysis: '深度分析',
      current_events: '时事新闻',
      technical_deep_dive: '技术深挖',
      multi_faceted: '多面分析',
      code_task: '代码任务',
      creative_task: '创意任务',
    },
    depths: {
      quick: '快速查询',
      standard: '标准研究',
      deep: '深度研究',
    },
  },
  sessionDiff: {
    collapseTitle: '折叠文件列表',
    expandTitle: '查看本会话所有改动',
  },
};

export const chatTraceEn: ChatTraceCopy = {
  generatingSrOnly: 'Generating response',
  copySelection: 'Copy selected text',
  streamingAria: 'Generating response',
  blockedCapabilitiesTitle: 'Some selected capabilities were unavailable this turn',
  compaction: {
    active: 'Compacting context',
    failed: 'Compaction failed',
    freed: 'Freed {tokens}',
    compacted: 'Context compacted',
  },
  todo: {
    expand: 'Expand task list',
    collapse: 'Collapse task list',
    done: 'Done',
    remaining: { one: '{count} task left', other: '{count} tasks left' },
    editHint: 'Only edits this displayed line; does not change the plan',
  },
  expandable: {
    showMore: { one: 'Show more ({count} line total)', other: 'Show more ({count} lines total)' },
    collapse: 'Show less',
  },
  turnPhase: {
    capabilitiesBlocked: { one: '{count} capability unavailable', other: '{count} capabilities unavailable' },
    capabilitiesInvoked: { one: '{count} capability used', other: '{count} capabilities used' },
  },
  workCardPhase: {
    running: 'Running',
    needs_input: 'Needs confirmation',
    done: 'Done',
    failed: 'Failed',
    closed: 'Closed',
  },
  neoTag: {
    emptyDraft: 'Describe what you want Neo to do.',
    emptyContinuation: 'Describe what you want Neo to do next.',
  },
  fork: {
    stillRunning: 'Stop the running task before creating a branch',
    created: 'Branch created: {label}',
    failed: 'Could not create branch: {error}',
    workspaceModes: {
      shared_current: 'Conversation history + current files',
      isolated_at_anchor: 'Conversation history + snapshot at this reply',
    },
  },
  workCardLoadFailed: 'Could not load Neo work cards',
  researchProgress: {
    titlePrefix: 'Deep research - {phase}',
    autoTriggered: 'Auto-triggered',
    iteration: 'Iteration {current}/{max}',
    coverage: 'Coverage {percent}%',
    sourcesLabel: 'Sources:',
    deepen: 'Go deeper',
    stop: 'Stop research',
    phases: {
      planning: 'Planning',
      researching: 'Researching',
      reporting: 'Writing report',
      complete: 'Research complete',
      error: 'Research failed',
    },
    sources: {
      web_search: 'Web search',
      WebSearch: 'Web search',
      news_search: 'News search',
      academic_search: 'Academic search',
      code_search: 'Code search',
      documentation: 'Official docs',
      mcp_deepwiki: 'DeepWiki',
      mcp_github: 'GitHub',
      local_codebase: 'Local code',
      memory_store: 'Memory store',
    },
  },
  semanticResearch: {
    autoEnabled: 'Deep research enabled automatically',
    intentLabel: 'Intent: {intent}',
    confidenceLabel: 'Confidence: {percent}%',
    intents: {
      simple_lookup: 'Quick lookup',
      factual_question: 'Factual question',
      explanation: 'Explanation',
      comparison: 'Comparison',
      analysis: 'Deep analysis',
      current_events: 'Current events',
      technical_deep_dive: 'Technical deep dive',
      multi_faceted: 'Multi-faceted analysis',
      code_task: 'Coding task',
      creative_task: 'Creative task',
    },
    depths: {
      quick: 'Quick lookup',
      standard: 'Standard research',
      deep: 'Deep research',
    },
  },
  sessionDiff: {
    collapseTitle: 'Collapse file list',
    expandTitle: 'Review all changes in this conversation',
  },
};
