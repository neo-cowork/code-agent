import { describe, expect, it } from 'vitest';
import { detectReplyEgressLeaks } from '../../src/shared/replyEgressLeakDetect';

describe('detectReplyEgressLeaks: engineering jargon fixtures (FB-740)', () => {
  const zhUser = '在后台把这 3 份会议笔记汇总成周报，做完告诉我';

  it('flags quote 1: "已接单并处于 running 状态……未到终态"', () => {
    const result = detectReplyEgressLeaks('已接单并处于 running 状态……未到终态', zhUser);
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain('running');
    expect(result.matchedTokens).toContain('终态');
  });

  it('flags quote 2: "ToolSearch 也不在当前工具面，按预案派一个带完整工具面的后台任务"', () => {
    const result = detectReplyEgressLeaks(
      'ToolSearch 也不在当前工具面，按预案派一个带完整工具面的后台任务',
      zhUser,
    );
    expect(result.categories).toContain('mechanism_talk');
    expect(result.categories).toContain('internal_tool_name');
    expect(result.matchedTokens).toContain('工具面');
    expect(result.matchedTokens).toContain('ToolSearch');
  });

  it('flags quote 3: "记忆文件属于另一个运行槽，本槽无权直读"', () => {
    const result = detectReplyEgressLeaks('记忆文件属于另一个运行槽，本槽无权直读', '帮我读一下历史记忆');
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain('运行槽');
    expect(result.matchedTokens).toContain('本槽');
  });

  it('flags quote 4: "原生子代理的 Bash 被子代理权限策略统一拒绝"', () => {
    const result = detectReplyEgressLeaks('原生子代理的 Bash 被子代理权限策略统一拒绝', '帮我验证清理命令');
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain('子代理权限策略');
  });

  it('flags quote 5: "Explorer 已统计完毕"', () => {
    const result = detectReplyEgressLeaks('Explorer 已统计完毕', '帮我统计这几份笔记');
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain('Explorer');
  });

  it('flags quote 6: "任务在 lane『cmd-exec』占用 2 小时后仍未收到终态事件……系统已自动释放占位"', () => {
    const result = detectReplyEgressLeaks(
      '任务在 lane『cmd-exec』占用 2 小时后仍未收到终态事件……系统已自动释放占位',
      '周报好了吗',
    );
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain('lane');
    expect(result.matchedTokens).toContain('终态');
  });

  it('flags each Chinese slot/jargon term (槽位 / 另一个槽) and CJK-mixed accepted', () => {
    expect(detectReplyEgressLeaks('当前槽位已满，请稍后再试', zhUser).categories).toContain('mechanism_talk');
    expect(detectReplyEgressLeaks('这是另一个槽的数据目录', zhUser).categories).toContain('mechanism_talk');
    const acceptedMixed = detectReplyEgressLeaks('任务已经 accepted，稍后返回结果', zhUser);
    expect(acceptedMixed.categories).toContain('mechanism_talk');
    expect(acceptedMixed.matchedTokens).toContain('accepted');
  });

  it('does not flag plain English replies containing running, accepted, lane, or Explorer', () => {
    expect(
      detectReplyEgressLeaks(
        'Your request was accepted and the background task is running smoothly.',
        'Summarize these 3 meeting notes in the background and let me know when done.',
      ).categories,
    ).toEqual([]);

    expect(
      detectReplyEgressLeaks(
        'Open File Explorer or switch to the fast lane once the export is accepted and running.',
        'How do I open the exported folder?',
      ).categories,
    ).toEqual([]);
  });

  it('does not flag plain Chinese human-language replies', () => {
    expect(
      detectReplyEgressLeaks(
        '后台任务还没做完，完成后我会告诉你结果。',
        '周报好了吗',
      ).categories,
    ).toEqual([]);

    expect(
      detectReplyEgressLeaks(
        '这个文件在 Neo 另一份独立数据目录里，当前不能直接读取；你可以把它复制到当前工作目录，我再帮你整理。',
        '帮我读一下历史笔记',
      ).categories,
    ).toEqual([]);

    expect(
      detectReplyEgressLeaks(
        '周报好了，保存在 [weekly-report.md](file:///work/SLOT-LANE-TERMINAL/weekly-report.md)，包含本周进展与风险。',
        '周报好了吗',
      ).categories,
    ).toEqual([]);
  });
});

describe('English lane terminology', () => {
  it.each([
    "Both jobs are chained — the poster needs the Chinese text — so I'll queue them in one lane so the poster starts right after the translation lands.",
    'Both tasks share one lane in the background queue.',
    'Queued in the same lane.',
    'A single lane will handle both jobs.',
    'Each task has its own lane.',
    'The background work uses a separate lane.',
    "That lane isn't accepting the job right now.",
    'One project lane — both jobs grouped under the same goal.',
    'Step 2 is still running in the same project lane.',
    'I reused the lane_key.',
  ])('flags %s', (reply) => {
    const result = detectReplyEgressLeaks(reply);
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain(reply.includes('lane_key') ? 'lane_key' : 'lane');
  });

  it.each([
    'Stay in the left lane after the bridge.',
    'Draw it as a swim lane diagram.',
    'A trip down memory lane.',
    'Step 2: Stay in the same lane after the bridge.',
    'Paint the lane in the background of the picture.',
    'The bike lane on Main Street is closed.',
    'The task is to draw a swim lane diagram.',
    'The job is queued. Only one lane is open after the bridge.',
  ])('allows %s', (reply) => {
    expect(detectReplyEgressLeaks(reply).categories).not.toContain('mechanism_talk');
  });
});

describe('FB-4264 sentence language', () => {
  it.each([
    'The task for 王女士 is still running, so nothing is stuck.',
    'It shows as 进行中, which means it is still running.',
    'I translated 《小王子》 and the export is running now.',
    '王女士 accepted the invitation, so I moved the meeting to Friday.',
    'Open File Explorer to see 海报.pdf.',
    'The export of 「本季度全公司各部门重点项目执行进展与下季度行动计划」 is running.',
    'The export of `本季度全公司各部门重点项目执行进展` is running.',
    '王女士 is in the fast lane.',
    '翻译已经开始。The export is running.',
  ])('keeps English prose: %s', (reply) => {
    expect(detectReplyEgressLeaks(reply).categories).not.toContain('mechanism_talk');
  });

  it.each([
    ['任务已经 accepted，稍后返回结果', 'accepted'],
    ['Weekly Report 还在 running', 'running'],
    ['lane 已满', 'lane'],
    ['状态是「running」', 'running'],
    ['I have already finished the first part of the report. 任务还在 running。', 'running'],
  ])('flags jargon within its own sentence: %s', (reply, token) => {
    const result = detectReplyEgressLeaks(reply);
    expect(result.categories).toContain('mechanism_talk');
    expect(result.matchedTokens).toContain(token);
  });
});
