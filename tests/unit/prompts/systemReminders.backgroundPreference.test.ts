import { describe, expect, it, vi } from 'vitest';
import { getHostUiLocale } from '../../../src/host/config/hostUiLocale';
import { backgroundPreferenceOf } from '../../../src/host/prompts/systemReminders';
import {
  canHandOffToBackground,
  filterToolsByRunPolicy,
  deniedToolFinalReply,
  deniedToolRetryGuidance,
} from '../../../src/host/agent/runtime/toolRunPolicy';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getSessionCommandCenterTurnRulesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import {
  BACKGROUND_REFUSED_GUIDANCE,
  BACKGROUND_REFUSED_REPLY,
  BACKGROUND_REFUSED_REPLY_EN,
} from '../../../src/host/services/commandCenter/delegationGuidance';

vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn(() => 'zh') }));

describe('backgroundPreferenceOf and foreground refusal policy', () => {
  it('classifies explicit background requests, bie compounds, refusals, stay-here directives, and neutral text', () => {
    expect(backgroundPreferenceOf('交给后台做')).toBe('requested');
    expect(backgroundPreferenceOf('run it in the background')).toBe('requested');
    expect(backgroundPreferenceOf('分别在后台跑')).toBe('requested');
    expect(backgroundPreferenceOf('特别说明：请在后台任务里做')).toBe('requested');
    expect(backgroundPreferenceOf('就在这里做个确认，主体交给后台做')).toBe('requested');

    expect(backgroundPreferenceOf('帮我在计算器窗口里算一下 128 加 375，你直接在这个对话里做，别交给后台。')).toBe('refused');
    expect(backgroundPreferenceOf('别交给后台')).toBe('refused');
    expect(backgroundPreferenceOf('这份报告别交给后台')).toBe('refused');
    expect(backgroundPreferenceOf('不要放后台')).toBe('refused');
    expect(backgroundPreferenceOf('就在这里做')).toBe('refused');
    expect(backgroundPreferenceOf('就在这儿做')).toBe('refused');
    expect(backgroundPreferenceOf('直接在这个对话里做')).toBe('refused');
    expect(backgroundPreferenceOf('就在这个对话里做')).toBe('refused');
    expect(backgroundPreferenceOf("don't run it in the background")).toBe('refused');
    expect(backgroundPreferenceOf('do it right here in this chat')).toBe('refused');
    expect(backgroundPreferenceOf('handle it in this conversation')).toBe('refused');

    expect(backgroundPreferenceOf('帮我查一下今天的新闻')).toBeNull();
    expect(backgroundPreferenceOf('导出管理后台数据，不要交给后台管理员')).toBeNull();
    expect(backgroundPreferenceOf('Summarize what we have done so far in this conversation.')).toBeNull();
    expect(backgroundPreferenceOf('list the images in this conversation')).toBeNull();
    expect(backgroundPreferenceOf('把之前在这个对话里做的表格发我')).toBeNull();
    expect(backgroundPreferenceOf('不要在当前会话里处理')).toBeNull();
    expect(backgroundPreferenceOf("don't do it in this conversation")).toBeNull();
  });

  it('withholds delegation on an explicit request to work alone, without changing proxy or file permissions', () => {
    const prompt = '只在当前工作目录制作，不用其他代理。最后附上原稿。';
    expect(backgroundPreferenceOf(prompt)).toBe('refused');
    expect(getSessionCommandCenterTurnRulesForPrompt(prompt)).not.toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(backgroundPreferenceOf('请逐件交付，不要再委派其他代理。')).toBe('refused');
    expect(backgroundPreferenceOf('不要使用其他代理服务器。')).toBeNull();
    expect(backgroundPreferenceOf('不使用其他代理地址')).toBeNull();
    const names = ['Read', 'Write', 'delegate_task', 'spawn_agent'];
    const tools = names.map(name => ({
      name,
      description: name,
      inputSchema: { type: 'object' as const, properties: {} },
      outputSchema: { type: 'object' as const, properties: {} },
      requiresPermission: false,
      permissionLevel: 'read' as const,
    }));
    const ctx = {
      foregroundToolFace: true, allowedToolNames: names, messages: [{ role: 'user', content: prompt }],
    } as Parameters<typeof canHandOffToBackground>[0];
    expect(canHandOffToBackground(ctx)).toBe(false);
    expect(filterToolsByRunPolicy(tools, ctx).map(t => t.name)).toEqual(['Read', 'Write']);
    const bgTurn = TurnState.forTest();
    bgTurn.beginRun('交给后台做');
    expect(filterToolsByRunPolicy(tools, { ...ctx, turn: bgTurn })
      .map(t => t.name)).toContain('delegate_task');
  });

  it('scopes refusal guidance and final reply to foreground handoff-capable turns and skips meta/rewound history', () => {
    const fgZh = {
      foregroundToolFace: true,
      unattendedTurn: false,
      allowedToolNames: ['Read', 'delegate_task'],
      turn: { runUserPrompt: '帮我在计算器窗口里算一下 128 加 375，你直接在这个对话里做，别交给后台。' },
    } as Parameters<typeof canHandOffToBackground>[0];
    expect(canHandOffToBackground(fgZh)).toBe(false);
    expect(deniedToolRetryGuidance(fgZh)).toBe(BACKGROUND_REFUSED_GUIDANCE);
    expect(deniedToolFinalReply(fgZh)).toBe(BACKGROUND_REFUSED_REPLY);

    expect(deniedToolRetryGuidance({ ...fgZh, foregroundToolFace: false })).not.toBe(BACKGROUND_REFUSED_GUIDANCE);
    expect(deniedToolFinalReply({ ...fgZh, foregroundToolFace: false })).not.toBe(BACKGROUND_REFUSED_REPLY);

    const fgEn = {
      ...fgZh,
      turn: { runUserPrompt: "Click Calculator and compute 128 + 375, don't hand it to the background." },
    } as Parameters<typeof canHandOffToBackground>[0];
    expect(canHandOffToBackground(fgEn)).toBe(false);
    expect(deniedToolFinalReply(fgEn)).toBe(BACKGROUND_REFUSED_REPLY);
    vi.mocked(getHostUiLocale).mockReturnValueOnce('en').mockReturnValueOnce('en');
    expect(deniedToolFinalReply(fgEn)).toBe(BACKGROUND_REFUSED_REPLY_EN);
    expect(deniedToolFinalReply(fgZh)).toBe(BACKGROUND_REFUSED_REPLY_EN);
    expect(deniedToolRetryGuidance(fgEn)).toBe(BACKGROUND_REFUSED_GUIDANCE);

    const withMetaAndRewound = {
      foregroundToolFace: true,
      unattendedTurn: false,
      allowedToolNames: ['Read', 'delegate_task'],
      turn: { runUserPrompt: '帮我在计算器窗口里算一下 128 加 375' },
      messages: [
        { id: 'm1', role: 'user', content: '别交给后台', isMeta: true },
        { id: 'm2', role: 'user', content: '别交给后台', visibility: 'rewound' },
        { id: 'm3', role: 'user', content: '帮我在计算器窗口里算一下 128 加 375' },
      ],
    } as unknown as Parameters<typeof canHandOffToBackground>[0];
    expect(canHandOffToBackground(withMetaAndRewound)).toBe(true);

    expect(getSessionCommandCenterTurnRulesForPrompt('帮我在计算器窗口里算一下 128 加 375，你直接在这个对话里做，别交给后台。'))
      .toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(getSessionCommandCenterTurnRulesForPrompt('帮我在计算器窗口里算一下 128 加 375'))
      .not.toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(getSessionCommandCenterTurnRulesForPrompt('帮我算一下', [{ role: 'user', content: '后面的事别交给后台' }]))
      .toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(getSessionCommandCenterTurnRulesForPrompt('帮我算一下', [
      { role: 'user', content: '别交给后台', isMeta: true },
      { role: 'user', content: '别交给后台', visibility: 'rewound' },
    ])).not.toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(getSessionCommandCenterTurnRulesForPrompt('交给后台做', [{ role: 'user', content: '别交给后台' }]))
      .not.toContain(BACKGROUND_REFUSED_GUIDANCE);
  });
});

it('binds negation and requests to an action', () => {
  expect(backgroundPreferenceOf('请把识别结果放后台运行')).toBe('requested');
  expect(backgroundPreferenceOf('请不用翻译直接放后台运行')).toBe('requested');
  expect(backgroundPreferenceOf('请解释什么叫后台任务')).toBeNull();
  for (const action of ['跑', '派', '执行', '启动', '发起', '新建', '开启']) {
    for (const count of ['一个', '两个', '十三个', '3 个']) {
      const text = action + count + '后台任务，生成 report.docx';
      expect(backgroundPreferenceOf(text), text).toBe('requested');
      expect(backgroundPreferenceOf('不要' + text), text).toBe('refused');
    }
  }
  expect(backgroundPreferenceOf('列出三个后台任务')).toBeNull();
  expect(backgroundPreferenceOf('用后台任务生成 report.docx')).toBe('requested');
  expect(backgroundPreferenceOf('不要把这个任务放到后台')).toBe('refused');
  expect(backgroundPreferenceOf('请不要在后台运行')).toBe('refused');
});
