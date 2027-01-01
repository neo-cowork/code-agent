import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const dicts = vi.hoisted(() => ({ zh: null as unknown, en: null as unknown }));
dicts.zh = zh;
dicts.en = en;

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: dicts[i18nState.language], language: i18nState.language }),
}));

vi.mock('../../../src/renderer/components/features/chat/TraceNodeRenderer', () => ({
  TraceNodeRenderer: ({ node }: { node: { type: string; content?: string } }) => (
    React.createElement('div', null, node.content || node.type)
  ),
}));
vi.mock('../../../src/renderer/components/features/chat/StreamingIndicator', () => ({
  StreamingIndicator: () => null,
  getRunningToolStartTime: () => null,
  getRunningSubagentCount: () => 0,
}));
vi.mock('../../../src/renderer/components/features/chat/MessageBubble/TurnDiffSummary', () => ({
  TurnDiffSummary: () => null,
}));
vi.mock('../../../src/renderer/components/features/chat/ToolStepGroup', () => ({
  ToolStepGroup: () => React.createElement('div', null, 'tool group'),
}));

vi.mock('../../../src/renderer/stores/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/stores/appStore')>();
  return {
    ...actual,
    useAppStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useAppStore.getState>) => unknown) => (
        selector({ ...actual.useAppStore.getState(), disclosureLevel: 'advanced' })
      ),
      actual.useAppStore,
    ),
  };
});

import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';

const PROSE = 'The user wants to move this plan to a new chat, so I should check the existing sessions first.';
const ACTIVE_PROSE = "There's an active background task and no other tasks active.";
const LEAKY_THINKING = [
  PROSE,
  'I will call delegate_session after list_session_candidates returns a candidateSetId.',
  'Maybe memory_search or MemoryRead helps, ToolSearch and Glob could find tools, AskUserQuestion if unsure.',
  'Options: delegate_existing or create_new; the target session state is active.',
  'Raw echo {"status":"active"} and status: active, marked `active`; the session metadata says Active: 1/1d...',
  ACTIVE_PROSE,
].join('\n');

function renderThinking(language: 'zh' | 'en', thinking = LEAKY_THINKING, status: TraceTurn['status'] = 'completed'): string {
  i18nState.language = language;
  const turn: TraceTurn = {
    turnNumber: 1,
    turnId: 'turn-1',
    status,
    startTime: 100,
    endTime: 900,
    nodes: [
      { id: 'user-1', type: 'user', content: 'hi', timestamp: 100 },
      {
        id: 'a-0-text', type: 'assistant_text', content: '', timestamp: 200,
        thinking,
      } as TraceTurn['nodes'][number],
      { id: 'a-final', type: 'assistant_text', content: 'final answer', timestamp: 900 } as TraceTurn['nodes'][number],
    ],
  };
  return renderToStaticMarkup(React.createElement(TurnCard, { turn, defaultExpanded: true }));
}

const FORBIDDEN = [
  'delegate_session', 'list_session_candidates', 'candidateSetId', 'MemoryRead',
  'ToolSearch', 'create_new', 'delegate_existing', 'memory_search', 'AskUserQuestion',
];

describe('TurnCard → ThinkingDigestBanner — 展开的思考不外露内部工具名', () => {
  for (const language of ['zh', 'en'] as const) {
    it(`${language}: 展开的思考文本不含内部工具名/标识符，普通句子原样保留`, () => {
      const html = renderThinking(language);
      const scroller = html.slice(html.indexOf('thinking-digest-scroller'));
      expect(scroller).toContain('thinking-digest-scroller');
      for (const word of FORBIDDEN) expect(scroller).not.toContain(word);
      expect(scroller).not.toMatch(/\bGlob\b/);
      expect(scroller).toContain(PROSE);
      expect(scroller).not.toMatch(/state is active|status: active|&quot;status&quot;:&quot;active|`active`|Active: 1\/1d/);
      expect(scroller).toContain(ACTIVE_PROSE.replace("'", '&#x27;'));
      expect(scroller).toContain(language === 'en' ? 'Active chats: 1' : '活跃会话 1 个');
    });
  }
});

describe('expanded thinking about suggesting a new role', () => {
  const FIELDS = ['访谈费用核对专员', '核对发票与报销', '每周一列出缺票'];
  const ROLE = {
    kind: 'create_role', title: '设立访谈费用核对专员', draft: { name: FIELDS[0], responsibilities: FIELDS[1], initialRoutine: FIELDS[2] },
  };
  const BLOCK = '```wake_proposals\n' + JSON.stringify([ROLE], null, 2) + '\n```';
  const INTERNAL = /wake_proposals|new_role_suggestion|create_role|initialRoutine|propose_role|&quot;(?:kind|draft)&quot;/;
  // Taken from real Chinese and English runs.
  const PROSE_ABOUT_BLOCK = [
    'Then one sentence on why a dedicated role helps, plus the wake_proposals block at the very end.',
    'This fits the new_role_suggestion criteria: recurring weekly expense reconciliation.',
    'Should I mention "每周" in initialRoutine? I will call propose_role later, not create_role.',
    'The user writes in English, so title/name/responsibilities/initialRoutine in English.',
  ].join('\n');

  it.each(['zh', 'en'] as const)('%s: names the suggestion in plain words and keeps the reasoning', (language) => {
    const html = renderThinking(language, PROSE_ABOUT_BLOCK);
    expect(html).not.toMatch(INTERNAL);
    expect(html).toContain('Then one sentence on why a dedicated role helps, plus the ');
    expect(html).toContain('recurring weekly expense reconciliation.');
    expect(html).toContain(language === 'zh' ? '初始例行工作' : 'initial routine');
  });

  // A real run joined the identifier to a verb with a slash.
  it.each(['zh', 'en'] as const)('%s: names an identifier slash-joined to a word and keeps paths and links', (language) => {
    const html = renderThinking(language, [
      "so I can't do it) + suggest/create_role proposal.",
      'Or suggest/propose_role card.',
      'The notes stay in docs/create_role and https://example.com/suggest/create_role proposal.',
      'Keep ./suggest/create_role block and suggest/create_role.md as they are.',
    ].join('\n'));
    expect(html).toContain(language === 'zh' ? 'suggest/新建角色 proposal.' : 'suggest/new role proposal.');
    expect(html).not.toContain('suggest/propose_role card');
    for (const literal of [
      'docs/create_role', 'https://example.com/suggest/create_role proposal', './suggest/create_role block', 'suggest/create_role.md',
    ]) expect(html).toContain(literal);
  });

  it.each([
    ['zh', BLOCK], ['en', BLOCK], ['zh', BLOCK.replace(/^```\w+\n|\n```$/g, '')],
    ['en', JSON.stringify([{ ...ROLE, reason: '每周一都有新的一批' }])],
    // A real run wrapped its draft in the tag of the prompt section.
    ['zh', `<new_role_suggestion>\n${BLOCK}\n</new_role_suggestion>`],
  ] as const)('%s: shows a drafted block as its three fields', (language, block) => {
    const html = renderThinking(language, `Draft it first.\n${block}\nNow write the reply.`);
    expect(html).not.toMatch(INTERNAL);
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/[{}[\]]|```/);
    for (const text of ['Draft it first.', ...FIELDS, 'Now write the reply.']) expect(html).toContain(text);
  });

  it.each([9, 18, 30, 80, 140])('hides the block while its first %i characters have streamed in', (length) => {
    const html = renderThinking('zh', `Draft it first.\n${BLOCK.slice(0, length)}`, 'streaming');
    expect(html).toContain('Draft it first.');
    expect(html).not.toMatch(INTERNAL);
    expect(html).not.toContain('```');
  });

  it('leaves other JSON and titles in the reasoning alone', () => {
    const html = renderThinking('en', 'The export is ```json\n["Q3 report"]\n``` and the title stays "Q3 report".');
    expect(html).toContain('[&quot;Q3 report&quot;]');
    expect(html).toContain('the title stays &quot;Q3 report&quot;.');
  });
});
