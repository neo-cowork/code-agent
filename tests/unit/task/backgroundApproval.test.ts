import { describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { userMayWantApproval } from '../../../src/host/task/backgroundApproval';

let seq = 0;
const say = (role: 'user' | 'assistant', content: string, extra: Partial<Message> = {}): Message => ({ id: `m${seq += 1}`, role, content, timestamp: seq, ...extra });

describe('userMayWantApproval：模型自己加的「运行前先问」要有用户的话撑着', () => {
  it.each([
    '用终端命令运行 python3 整理.py ，原样照抄，不要先看文件内容，跑完告诉我输出。',
    '帮我把这个文件夹里的截图按月份归类，然后写一份说明。',
    '先建一个文件夹，再运行脚本，最后告诉我结果。',
    'Run python3 tidy.py and tell me the output.',
  ])('没提过：%s', (text) => {
    expect(userMayWantApproval([say('user', text)])).toBe(false);
  });

  it.each([
    '运行前先问我', '每一步都要我批准', '跑之前跟我说一声', '先给我看看命令', '删之前告诉我', '计划我看过再执行', '等我说可以再跑', '别直接动手',
    '每做一步停一下', '执行前必须让我确认', '不许擅自改文件',
    'Ask me before each command.', 'Run it by me first', "Don't do anything until I say so", 'Wait for my OK', 'I want to approve every step',
    '実行する前に聞いてください', 'Спроси меня сначала',
  ])('可能要求过：%s', (text) => {
    expect(userMayWantApproval([say('user', text)])).toBe(true);
    // 早先说的、后面没再提，也算
    expect(userMayWantApproval([say('user', text), say('assistant', '好的'), say('user', '运行 python3 整理.py')])).toBe(true);
  });

  it('用户答应了助手提的「先让你批准」也算；助手自己提、用户没接茬的不算', () => {
    const offer = say('assistant', '要不要每一步先让你批准？');
    expect(userMayWantApproval([say('user', '整理这个文件夹'), offer, say('user', '好')])).toBe(true);
    expect(userMayWantApproval([say('user', '整理这个文件夹'), offer, say('user', '就按你说的办，另外把上个月的截图也一起放进新文件夹里')])).toBe(true);
    expect(userMayWantApproval([say('user', '整理这个文件夹'), offer, say('user', '换个任务：把桌面上的会议记录合并成一个文档放到这里')])).toBe(false);
  });

  it('取不到用户的话、回答过提问卡：判断不了，保留先问', () => {
    expect(userMayWantApproval([])).toBe(true);
    expect(userMayWantApproval([say('user', '后台任务已完成', { isMeta: true })])).toBe(true);
    expect(userMayWantApproval([say('user', '整理文件夹'), say('assistant', '', { toolCalls: [{ id: 'q', name: 'AskUserQuestion', arguments: {} }] })])).toBe(true);
  });

  it('写给模型看的隐藏消息不是用户的话', () => {
    expect(userMayWantApproval([say('user', '整理文件夹'), say('user', '汇报时不要说是否获批', { isMeta: true })])).toBe(false);
  });
});
