import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TraceNode, TraceTurn } from '../../../src/shared/contract/trace';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { getTurnThinkingSegments } from '../../../src/renderer/components/features/chat/ThinkingDigestBanner';

const language = vi.hoisted(() => ({ value: 'zh' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: language.value === 'en' ? en : zh, language: language.value }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({
    processingSessionIds: new Set(), disclosureLevel: 'expert',
    openPreview: vi.fn(), openSettingsTab: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: unknown) => unknown) => selector({ currentSessionId: null }),
}));

let sequence = 0;
function status(status = 'running', detail?: string): TraceNode {
  const id = String(++sequence);
  return {
    id: `node-${id}`, type: 'tool_call', content: '', timestamp: sequence,
    toolCall: {
      id: `call-${id}`, name: 'task_status', args: {}, success: true,
      result: `internal-id-${id} [${status}]`,
      metadata: { sessionTask: { outcome: 'status', tasks: [{ shortName: '周报', status, detail }] } },
    },
  };
}
function thinking(content = '', field: 'thinking' | 'reasoning' = 'thinking'): TraceNode {
  const id = String(++sequence);
  return { id: `thinking-${id}`, type: 'assistant_text', content, timestamp: sequence, [field]: `核对状态 ${id}` };
}
function prose(content: string): TraceNode {
  const id = String(++sequence);
  return { id: `prose-${id}`, type: 'assistant_text', content, timestamp: sequence };
}
function otherTool(name: string): TraceNode {
  const id = String(++sequence);
  return {
    id: `tool-${id}`, type: 'tool_call', content: '', timestamp: sequence,
    toolCall: { id: `call-${id}`, name, args: {}, success: true, result: `${name} ok` },
  };
}
function turn(nodes: TraceNode[], turnNumber = 1): TraceTurn {
  return { turnId: `status-turn-${turnNumber}`, turnNumber, status: 'completed', startTime: 0, endTime: 100, nodes };
}
function render(nodes: TraceNode[], defaultExpanded = true): string {
  return renderToStaticMarkup(<TurnCard turn={turn(nodes)} defaultExpanded={defaultExpanded} isLastTurn />);
}
const cards = (html: string) => (html.match(/data-testid="tool-call-row-task_status"/g) ?? []).length;

describe('TurnCard → grouping → ToolStepGroup status polls separated by reasoning, prose, and other tools', () => {
  it('folds three identical reads across thinking/reasoning into one card with suffix 3', () => {
    const nodes = [status(), thinking(), status(), thinking('', 'reasoning'), status()];
    const original = JSON.stringify(nodes);
    const html = render(nodes);
    expect(cards(html)).toBe(1);
    expect(html).toContain('已查看 3 次');
    expect(html).toContain('进行中');
    expect(html).not.toContain('internal-id-');
    expect(html).not.toContain('[running]');
    expect(html).toContain('data-testid="thinking-digest"');
    expect(getTurnThinkingSegments(turn(nodes)).map((segment) => segment.id)).toEqual([nodes[1].id, nodes[3].id]);
    expect(JSON.stringify(nodes)).toBe(original);
  });

  it('folds identical polls across assistant prose (with or without thinking) while keeping prose in order', () => {
    const html = render([
      status(),
      thinking('还在核对来源。'),
      status(),
      prose('后台周报还在生成，稍等片刻。'),
      status(),
    ]);
    expect(cards(html)).toBe(1);
    expect(html).toContain('已查看 3 次');
    expect(html).toContain('还在核对来源');
    expect(html).toContain('后台周报还在生成，稍等片刻');
    expect(html.indexOf('tool-call-row-task_status')).toBeLessThan(html.indexOf('还在核对来源'));
    expect(html.indexOf('还在核对来源')).toBeLessThan(html.indexOf('后台周报还在生成，稍等片刻'));
  });

  it('keeps running → thinking → completed as two cards', () => {
    const html = render([status(), thinking(), status('completed')]);
    expect(cards(html)).toBe(2);
    expect(html).not.toContain('task-status-check-count');
    expect(html).toContain('已完成');
  });

  it('folds identical polls across intervening other tools (ListDirectory, Bash, Read) and prose in chronological order', () => {
    const html = render([
      status(),
      thinking(),
      otherTool('ListDirectory'),
      prose('顺便看下输出目录。'),
      otherTool('Bash'),
      status(),
      otherTool('Read'),
      status(),
    ]);
    expect(cards(html)).toBe(1);
    expect(html).toContain('已查看 3 次');
    expect(html).toContain('data-testid="tool-call-row-ListDirectory"');
    expect(html).toContain('data-testid="tool-call-row-Bash"');
    expect(html).toContain('data-testid="tool-call-row-Read"');
    expect(html).toContain('顺便看下输出目录');
    expect(html.indexOf('tool-call-row-task_status')).toBeLessThan(html.indexOf('tool-call-row-ListDirectory'));
    expect(html.indexOf('tool-call-row-ListDirectory')).toBeLessThan(html.indexOf('顺便看下输出目录'));
    expect(html.indexOf('顺便看下输出目录')).toBeLessThan(html.indexOf('tool-call-row-Bash'));
    expect(html.indexOf('tool-call-row-Bash')).toBeLessThan(html.indexOf('tool-call-row-Read'));
  });

  it('preserves status changes between repeated runs even across prose and other tools', () => {
    const html = render([
      status(),
      prose('仍在运行。'),
      status(),
      otherTool('ListDirectory'),
      status('completed'),
      thinking(),
      status('completed'),
    ]);
    expect(cards(html)).toBe(2);
    expect(html.match(/已查看 2 次/g)).toHaveLength(2);
    expect(html).toContain('进行中');
    expect(html).toContain('已完成');
  });

  it('does not bridge a changed detail or a failed status read', () => {
    expect(cards(render([status(), thinking(), status('running', '正在写周报')]))).toBe(2);
    const failed = status();
    failed.toolCall!.success = false;
    const html = render([status(), thinking(), failed, thinking(), status()]);
    expect(cards(html)).toBe(3);
    expect(html).not.toContain('task-status-check-count');
  });

  it('never merges identical polls across separate turns', () => {
    const html = renderToStaticMarkup(
      <>
        <TurnCard turn={turn([status(), prose('第一轮检查完成。')], 1)} defaultExpanded />
        <TurnCard turn={turn([status(), prose('第二轮检查完成。')], 2)} defaultExpanded isLastTurn />
      </>,
    );
    expect(cards(html)).toBe(2);
    expect(html).not.toContain('task-status-check-count');
    expect(html).toContain('第一轮检查完成');
    expect(html).toContain('第二轮检查完成');
  });

  it('renders the English folded check count across prose and other tools', () => {
    language.value = 'en';
    try {
      const html = render([status(), prose('Still working on the summary.'), otherTool('ListDirectory'), status()]);
      expect(cards(html)).toBe(1);
      expect(html).toContain('checked 2 times');
      expect(html).toContain('Still working on the summary.');
      expect(html).toContain('data-testid="tool-call-row-ListDirectory"');
    } finally {
      language.value = 'zh';
    }
  });
});
