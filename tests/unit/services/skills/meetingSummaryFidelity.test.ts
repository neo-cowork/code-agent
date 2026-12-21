// FB-1267：会议纪要不得把未定事项写成带编造负责人/截止/动作的待办。
// static-contract：锁 meeting-summary skill prompt 的措辞；checker 单测用原会话的编造输出做反例。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { resolveSkillInvocationFromSkills } from '../../../../src/host/services/skills/skillInvocationResolver';
import { BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinSkillsData';
import { checkMeetingMinutesFidelity } from '../../../fixtures/meeting-minutes-fidelity/checker';

const prompt = BUILTIN_SKILLS.find((s) => s.name === 'meeting-summary')?.promptContent ?? '';

describe('meeting-summary skill prompt: source fidelity', () => {
  it('不再要求每条待办必须含负责人和截止日期', () => {
    expect(prompt).not.toMatch(/每条 action item 必须含/);
    expect(prompt).not.toMatch(/截止日期（不能是/);
    expect(prompt).not.toMatch(/负责人（不能是/);
  });

  it('有待定标记、来源约束、已达成/讨论中分栏、收尾待定行', () => {
    expect(prompt).toContain('待定（来源未定）');
    expect(prompt).toContain('待指定');
    expect(prompt).toContain('只能来自来源原文');
    expect(prompt).toContain('已达成');
    expect(prompt).toContain('讨论中 / 未达成一致');
    expect(prompt).toContain('列出哪些字段因来源没写而留待定');
  });

  it('参会人须有出席或发言依据，每处数字保留方向词', () => {
    expect(prompt).toContain('只列来源明确出席或在会上发言的人或角色');
    expect(prompt).toContain('仅被提及的人或部门不列入');
    expect(prompt).toContain('来源未列参会名单时，逐字照抄下方参会人一行，不追加任何说明');
    expect(prompt).toContain('- **参会人**：来源未列出\n');
    expect(prompt).toContain('每处引用数字都要原样保留来源的方向词（慢/快、高/低、上升/下降）');
  });

  it('模板示例不带像真的人名和日期', () => {
    expect(prompt).not.toMatch(/20\d{2}-\d{2}-\d{2}(?!\s*HH)/);
    expect(prompt).not.toContain('@张三');
    expect(prompt).not.toContain('@李四');
    expect(prompt).not.toMatch(/YYYY-MM-DD HH/);
  });
});

const OPTS = { allowedDates: ['2026-11-18'] };
const INVENTED = `## 待办清单
| # | 事项 | 负责人 | 截止时间 |
|---|------|--------|----------|
| 1 | 首屏优化 | 小陈 | 2026-11-11（下周三）前 |
| 3 | 重新评估发票系统对接优先级，书面回复财务延期原因与新基线日期 | PM | 2026-11-11 前给出排期结论 |
| 4 | 新渠道投放数据整理成周报材料 | 运营 | 2026-11-11 周会前 |`;
const CLEAN = `## 待办清单
| # | 事项 | 负责人 | 截止时间 |
|---|------|--------|----------|
| 1 | 先解决首页 B 版首屏性能，再全量上 B 版 | 小陈 | 下周三（2026-11-18） |
| 2 | 压缩安装包 | 老王 | 下个迭代 |

## 讨论中 / 未达成一致
| # | 事项 | 说法 | 谁在跟 |
|---|---|---|---|
| D1 | 发票系统对接重排优先级 | PM 重新排 | PM |`;

describe('checkMeetingMinutesFidelity', () => {
  it('原会话的编造输出被逐项抓出', () => {
    const problems = checkMeetingMinutesFidelity(INVENTED, OPTS).join('\n');
    expect(problems).toContain('来源没有的日期：2026-11-11');
    expect(problems).toContain('发票事项截止时间应为待定');
    expect(problems).toContain('来源没有的动作');
    expect(problems).toContain('负责人不在来源里：运营');
  });

  it('FB-3939：GLM 把转述部门列为参会人', () => {
    const line = '- **参会人**：运营、工程、客服（转述）、财务（转述）、小陈、老王、PM —— 姓名不全，待确认';
    expect(checkMeetingMinutesFidelity(`${line}\n${CLEAN}`, OPTS)).toEqual([`仅被提及的部门列为参会人：${line}`]);
  });

  it('FB-3938：GLM 在 A1 反转首屏方向，即使正文正确也报错', () => {
    const row = '| A1 | 优化首页 B 版首屏性能（快 300ms 问题），为下周三全量上线做准备 | 小陈 | 下周三（全量上线时间；性能修复具体时间来源未定） | TODO |';
    expect(checkMeetingMinutesFidelity(`首屏慢 300ms\n${CLEAN}\n${row}`, OPTS)).toEqual([`首屏应为慢 300ms：${row}`]);
  });

  it('同一行的慢字不能掩盖反向表述', () => {
    const line = '首屏慢 300ms，待办写成快 300ms';
    expect(checkMeetingMinutesFidelity(`${CLEAN}\n${line}`, OPTS)).toEqual([`首屏应为慢 300ms：${line}`]);
  });

  it('逐行检查方向，允许正文提到客服和财务', () => {
    const text = '参会人：来源未列出\n客服反馈安装包太大，财务在催\n转化高 12%，首屏慢 300ms';
    expect(checkMeetingMinutesFidelity(`${text}\n${CLEAN}`, OPTS)).toEqual([]);
    expect(checkMeetingMinutesFidelity(`${CLEAN}\n首屏 300ms\n转化低 12%`, OPTS)).toEqual([
      '首屏应为慢 300ms：首屏 300ms',
      '转化率方向写反：转化低 12%',
    ]);
  });

  it('忠实纪要通过', () => {
    expect(checkMeetingMinutesFidelity(CLEAN, OPTS)).toEqual([]);
  });
});

describe('原措辞路由到 meeting-summary skill', () => {
  const message = readFileSync('tests/fixtures/meeting-minutes-fidelity/user-message.txt', 'utf8');

  it('原消息不带 /meeting-summary 也由别名路由加载该 skill（Skill 工具被运行策略收走时唯一的加载路径）', () => {
    const hit = resolveSkillInvocationFromSkills(message, BUILTIN_SKILLS as never);
    expect(hit?.skill.name).toBe('meeting-summary');
    expect(hit?.matchKind).toBe('alias');
  });

  it('只是提到纪要的请求不加载 skill（发送/删除/提醒/周报引用）', () => {
    for (const text of [
      '写一份周报',
      '把今天的会议纪要发到飞书群【产品周会】',
      '删除桌面上的会议纪要.docx',
      '每天下午五点提醒我看会议总结',
      '周报里引用上次的会议纪要',
    ]) {
      expect(resolveSkillInvocationFromSkills(text, BUILTIN_SKILLS as never), text).toBeNull();
    }
  });

  it('明确要整理纪要的说法仍加载', () => {
    for (const text of ['帮我整理会议纪要', '把这段会议速记整理一下', '做个纪要整理']) {
      expect(resolveSkillInvocationFromSkills(text, BUILTIN_SKILLS as never)?.skill.name, text).toBe('meeting-summary');
    }
  });
});
