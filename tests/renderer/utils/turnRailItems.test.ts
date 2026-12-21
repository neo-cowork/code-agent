import { describe, expect, it } from 'vitest';
import type { TraceNode, TraceTurn } from '../../../src/shared/contract/trace';
import {
  TURN_RAIL_MIN_TURNS,
  buildTurnRailItems,
  getTurnFinalTextNode,
} from '../../../src/renderer/utils/turnRailItems';
import { languages } from '../../../src/renderer/i18n';

function node(type: TraceNode['type'], content: string, extra: Partial<TraceNode> = {}): TraceNode {
  return { id: `${type}-${content.slice(0, 8)}-${Math.random()}`, type, content, timestamp: 1, ...extra };
}

function turn(turnNumber: number, nodes: TraceNode[]): TraceTurn {
  return { turnNumber, turnId: `turn-${turnNumber}`, nodes, status: 'completed', startTime: turnNumber };
}

// The rail is built for the Chinese UI here: template and language are passed the way the chat view passes them.
function railItems(turns: TraceTurn[]) {
  return buildTurnRailItems(turns, languages.zh.roleEditReceipt.userPrompt, undefined, 'zh');
}

describe('buildTurnRailItems', () => {
  it('旧组队行：确定性前缀被剥掉，旧主理人 brief 行的轮不进轨道', () => {
    const brief = '你是主理人。\n执行铁律：第一步必须调用 spawn_agent；\nagents JSON：[{"role":"溯真"}]';
    const items = railItems([
      turn(1, [node('user', '【组队 · 产品规格】会员增长方案'), node('assistant_text', '团队已启动')]),
      turn(2, [node('user', brief), node('assistant_text', '定稿如下')]),
    ]);
    expect(items.map((item) => item.prompt)).toEqual(['会员增长方案']);
  });

  it('每轮一项：用户那句做提示预览、最后一条有正文的 Neo 回复做结论预览', () => {
    const items = railItems([
      turn(1, [node('user', '把封面标题改成《8 月客户之声周报》'), node('assistant_text', ''), node('assistant_text', '标题已更新，封面和页眉同步改好。')]),
      turn(2, [node('user', '再加页码'), node('tool_call', 'Edit'), node('assistant_text', '页码加好了。')]),
    ]);
    expect(items).toEqual([
      { turnId: 'turn-1', turnNumber: 1, prompt: '把封面标题改成《8 月客户之声周报》', response: '标题已更新，封面和页眉同步改好。', queuedMessages: [] },
      { turnId: 'turn-2', turnNumber: 2, prompt: '再加页码', response: '页码加好了。', queuedMessages: [] },
    ]);
  });

  it('pairs the first response and each queued preview with its own question', () => {
    const second = node('user', '最后单独回复「收到了」');
    const third = node('user', '3加5是多少？');
    const [item] = railItems([turn(1, [
      node('user', '列出数字'), node('assistant_text', '准备中'), node('assistant_text', '一 二 三'),
      node('assistant_text', '  '), second, node('assistant_text', '收到了'),
      third, node('tool_call', ''), node('assistant_text', '8'),
    ])]);
    expect(item.response).toBe('一 二 三');
    expect(item.queuedMessages).toEqual([
      { nodeId: second.id, prompt: second.content, response: '收到了' },
      { nodeId: third.id, prompt: third.content, response: '8' },
    ]);
  });

  it('keeps added messages in order, excludes the first user and uses the same preview rule', () => {
    const first = node('user', 'Summarize the notes');
    const added = [node('user', 'Also add\n risks'), node('user', 'Shorten it'), node('user', 'x'.repeat(60))];
    const [item] = railItems([turn(1, [first, node('assistant_text', 'Working'), ...added])]);
    expect(item.queuedMessages).toEqual([
      { response: '', nodeId: added[0].id, prompt: 'Also add risks' },
      { response: '', nodeId: added[1].id, prompt: 'Shorten it' },
      { response: '', nodeId: added[2].id, prompt: `${'x'.repeat(50)}…` },
    ]);
    expect(item.prompt).toBe(first.content);
  });

  it('预览折叠换行并按 50 / 120 字截断加省略号', () => {
    const longPrompt = '一'.repeat(60);
    const longResponse = '二'.repeat(130);
    const [item] = railItems([
      turn(1, [node('user', `第一行\n\n  第二行  `), node('assistant_text', `结论第一行\n结论第二行`)]),
    ]);
    expect(item.prompt).toBe('第一行 第二行');
    expect(item.response).toBe('结论第一行 结论第二行');
    const [clipped] = railItems([turn(2, [node('user', longPrompt), node('assistant_text', longResponse)])]);
    expect(clipped.prompt).toBe(`${'一'.repeat(50)}…`);
    expect(clipped.response).toBe(`${'二'.repeat(120)}…`);
  });

  it('没有文字的轮（图片/命令）预览留空，由界面按序号显示', () => {
    const [item] = railItems([turn(3, [node('user', '   '), node('tool_call', 'Bash')])]);
    expect(item).toEqual({ turnId: 'turn-3', turnNumber: 3, prompt: '', response: '', queuedMessages: [] });
  });

  it('语音派活轮的结论跳过带 voiceDispatch 的指令节点（与 TurnCard 折叠视图同口径）', () => {
    const dispatchNode = node('assistant_text', '改写后的派活指令', { metadata: { voiceDispatch: { workItemId: 'w1' } } as TraceNode['metadata'] });
    const voiceTurn = turn(4, [node('user', '帮我整理周报'), node('assistant_text', '整理好了'), dispatchNode]);
    expect(getTurnFinalTextNode(voiceTurn, true)?.content).toBe('整理好了');
    expect(getTurnFinalTextNode(voiceTurn, false)?.content).toBe('改写后的派活指令');
  });

  it('出现门槛是 8 轮（爸 09-02 定：短会话不需要导航）', () => {
    expect(TURN_RAIL_MIN_TURNS).toBe(8);
  });
});
