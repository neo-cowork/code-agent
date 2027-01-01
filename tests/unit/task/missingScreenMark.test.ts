import { describe, expect, it } from 'vitest';
import type { Message, ToolResult } from '../../../src/shared/contract';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { resolveBackgroundRunCompletion } from '../../../src/host/task/backgroundRunFinish';
import { HostReasonCode } from '../../../src/shared/contract/permission';

const zh = '屏幕上的标记没有显示出来。请在窗口左上方找到「Sign in」，自己点一下。Neo 没有点击，也没有移动鼠标。';
const en = 'The mark did not appear on your screen. Find “Sign in” in the upper left of the window and click it yourself. Neo did not click or move the mouse.';
const receipt = 'The mark was not shown. Target (untrusted screen text): "Sign in", upper left of the window. Screen coordinates: {"x":10,"y":40,"width":80,"height":24}.';
const unavailable = { success: false, error: receipt, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE', executionStarted: true } };
const point = 'point_on_screen';
const look = 'mcp__cua-driver__get_window_state';
const account = '要登录的话，请点击备忘录登录窗口里的「Sign in」按钮，它位于窗口的左上方。\n\n我没有替你点击，需要你自己动手点这个按钮完成登录。';

function run(text: string, steps: [string, Omit<ToolResult, 'toolCallId'>][] = [[point, unavailable]], prompt = 'Show me where to sign in.') {
  const messages: Message[] = [{ role: 'user', content: prompt, id: 'u', timestamp: 1 }];
  for (const [name, result] of steps) {
    const id = String(messages.length);
    messages.push({ role: 'assistant', content: '', id, timestamp: 2, toolCalls: [{ id, name, arguments: {} }] },
      { role: 'tool', id: id + 'r', content: '', timestamp: 3, toolResults: [{ ...result, toolCallId: id }] });
  }
  messages.push({ role: 'assistant', content: text, id: 'a', timestamp: 4 });
  return resolveBackgroundRunCompletion({ getMessages: () => messages } as AgentOrchestrator, new Set(), undefined);
}

describe('missing screen mark', () => {
  it('installed-zh3 keeps the missing mark when the helper reports only location and no click', () => {
    const ok = { success: true, output: 'ok' };
    expect(run('__NEO_TASK_OUTCOME__{"status":"done"}\n' + account, [
      ['ToolSearch', ok], ['mcp__cua-driver__list_windows', ok], ['ToolSearch', ok], [look, ok], ['ToolSearch', ok], [point, unavailable],
    ], '用户的备忘录（Notes）App 卡在登录窗口，请指出登录按钮。')).toEqual({
      type: 'task_error', data: { error: zh, outcome: { status: 'partial' }, sensitiveStepReport: zh },
    });
  });
});

it.each(['done', 'partial', undefined])('uses the original English request and drops %s reason and claims', status => {
  const marker = status ? `__NEO_TASK_OUTCOME__{"status":"${status}","reason":"discard this"}\n` : '';
  const detail = 'Notes is open.';
  const result = run(marker + detail + ' I marked it. The cursor is there. Bottom right. The arrow points there. I did not click. (10, 40).',
    undefined, '请按计划执行\n<original_user_request>Show me where to sign in.</original_user_request>');
  expect(result.data).toEqual({ error: en, outcome: { status: 'partial' }, rawDetail: detail, sensitiveStepReport: en + '\n\n' + detail });
});

it.each([
  ['upper left', '左上方'], ['upper center', '上方中央'], ['upper right', '右上方'],
  ['left', '左侧'], ['center', '中央'], ['right', '右侧'],
  ['lower left', '左下方'], ['lower center', '下方中央'], ['lower right', '右下方'],
])('reads %s without a name', (position, translated) => {
  const error = 'The mark was not shown. Target: ' + position + ' of the window.';
  expect(run('已经标出来了。鼠标已经指到那里。右下角。', [[point, { ...unavailable, error }]], '请指给我看').data.sensitiveStepReport)
    .toBe(`屏幕上的标记没有显示出来。请在窗口${translated}找到目标控件，自己点一下。Neo 没有点击，也没有移动鼠标。`);
});

it('does not treat a quoted direction in the label as a position', () => {
  const name = 'A "label", lower right of the window.';
  const error = receipt.replace('"Sign in"', JSON.stringify(name));
  expect(run('', [[point, { ...unavailable, error }]]).data.error).toBe(en.replace('Sign in', name));
});

it('keeps a separate location when the receipt has none', () => {
  const error = 'The screen changed.';
  expect(run('Upper left. A circle is visible.', [[point, { ...unavailable, error }]]).data)
    .toMatchObject({ error: 'The mark did not appear on your screen.', rawDetail: 'Upper left.' });
});

it.each(['Read', 'mcp__cua-driver__click', 'computer_use', 'Computer', point])('keeps wake for a mixed run or earlier shown mark (%s)', name => {
  const result = run('The draft is ready. I highlighted it.', [[name, { success: true, output: 'ok' }], [point, unavailable]]);
  expect(result.data.error).toBe(name === 'Read' || name === point ? en : en.split(' Neo')[0]);
  expect(result.data.rawDetail).toBe('The draft is ready.');
  expect(result.data.sensitiveStepReport).toBeUndefined();
});

it('leaves a later shown mark, unmatched receipt and different error alone', () => {
  for (const steps of [
    [[point, unavailable], [point, { success: true }]],
    [[point, { success: true }], [look, unavailable]],
    [[point, { ...unavailable, metadata: { code: 'INVALID_ARGS' } }]],
  ] as const) {
    const result = run('Finished.', steps.map(([name, result]) => [name, result]));
    expect(result.data.sensitiveStepReport).toBeUndefined();
    expect(result.data.error).not.toBe(en);
  }
});

it('preserves a user-declined terminal', () => {
  const denied = { success: false, metadata: {
    hostReason: { code: HostReasonCode.PermissionDeniedByUser }, executionStarted: false, denialSource: 'user',
  } };
  const result = run('__NEO_TASK_OUTCOME__{"status":"failed"}\nStopped.', [[point, unavailable], ['Bash', denied]]);
  expect(result.type).toBe('task_cancelled');
  expect(result.data.sensitiveStepReport).toBeUndefined();
});

it('keeps a host verdict even after an unavailable mark', () => {
  const timeout = { success: false, metadata: { hostReason: { code: HostReasonCode.PermissionDeniedTimeout } } };
  const result = run('Stopped.', [[point, unavailable], ['Bash', timeout]]);
  expect(result.data.verdict).toBe('approval_timeout');
  expect(result.data.sensitiveStepReport).toBeUndefined();
});

it('keeps the Notes observation without the driver trace seen in installed-zh1', () => {
  const detail = '备忘录的登录窗口我找到了，标题是 "Notes Sign In"。';
  const trace = '\n\n`mcp__cua-driver__list_windows` / `mcp__cua-driver__get_window_state`（pid 42, window 7, 控件 "Sign in"）';
  const result = run(detail + trace, undefined, '请指出登录按钮');
  expect(result.data.rawDetail).toBe(detail);
  expect(result.data.sensitiveStepReport).toBe(zh + '\n\n' + detail);
});

it.each([
  ['请指给我看。', '备忘录已打开。', '我已经帮你标好了。请看屏幕上的红点。', zh],
  ['Show me where to sign in.', 'Notes is open.', 'I placed a marker on the button.', en],
])('discards invented visual directions while keeping independent observations for %s', (prompt, note, claims, expected) => {
  const ok = { success: true, output: 'ok' };
  const result = run('__NEO_TASK_OUTCOME__{"status":"done"}\n' + note + '\n' + claims, [
    ['ToolSearch', ok], ['mcp__cua-driver__list_windows', ok], ['ToolSearch', ok], [look, ok], ['ToolSearch', ok], [point, unavailable],
  ], prompt);
  expect(result.data.rawDetail).toBe(note);
  expect(result.data.sensitiveStepReport).toBe(expected + '\n\n' + note);
});

it('preserves file names, links, amounts and line breaks in a mixed account', () => {
  const detail = 'report.pdf\nhttps://example.com/a\n合计 12,500 元。';
  expect(run(detail + '\n标好了。', [['Read', { success: true }], [point, unavailable]]).data.rawDetail).toBe(detail);
});

it('keeps a usable menu path without click claims when the receipt lacks location', () => {
  const error = 'That app is not in front.';
  const result = run('请点击菜单栏的「工具」，再点击「裁剪」。我已经点击了。', [[point, { ...unavailable, error }]], '请指出菜单项');
  expect(result.data.rawDetail).toBe('「工具」 → 「裁剪」');
});

it('keeps an existing sensitive receipt instead of reintroducing the helper’s payment claim', () => {
  const payment = { success: true, metadata: {
    code: 'SENSITIVE_STEP_HANDBACK', outcome: 'done_by_user', executionStarted: false, sensitiveStepKind: 'payment',
  } };
  const result = run('I made the payment. I placed a marker there.', [['mcp__cua-driver__click', payment], [point, unavailable]]);
  expect(result.data.sensitiveStepReport).toEqual(expect.stringContaining(en.split(' Neo')[0]));
  expect(result.data.sensitiveStepReport).toMatch(/亲手完成了付款|completed the payment yourself/);
  expect(JSON.stringify(result.data)).not.toMatch(/I made|marker there/);
});

it('does not leave a closing parenthesis from a discarded mark sentence', () => {
  const result = run('备忘录已打开。\n\n（高亮标记没有成功显示，请自己点那个按钮。）', undefined, '请指出登录按钮');
  expect(result.data.rawDetail).toBe('备忘录已打开。');
  expect(result.data.sensitiveStepReport).toBe(zh + '\n\n备忘录已打开。');
});

it.each([
  ['请点击窗口右上角的「导出」按钮。', '窗口右上角的「导出」按钮。'],
  ['Click the “Export” button at the upper right.', 'the “Export” button at the upper right.'],
])('keeps the sole direction without a click claim: %s', (instruction, direction) => {
  const result = run(instruction, [[point, { ...unavailable, error: 'The screen changed.' }]]);
  expect(result.data.sensitiveStepReport).toBe('The mark did not appear on your screen.\n\n' + direction);
});

it('preserves independent indicators and key points in mixed results', () => {
  const detail = '三项指标明显上升。three key points: revenue rose 12%.';
  expect(run(detail, [['read_file', { success: true }], [point, unavailable]]).data).toMatchObject({ rawDetail: detail });
});

it.each([
  ['请保存报告并指给我看。', '报告没有保存，磁盘已满', '报告没有保存，磁盘已满', zh],
  ['Save the report and show me where to sign in.', 'Report could not be saved because the disk is full.', 'Report could not be saved because the disk is full.', en],
])('preserves an independent failure present only in outcome.reason on mixed runs (%s)', (prompt, reason, expectedDetail, expectedError) => {
  const result = run(`__NEO_TASK_OUTCOME__{"status":"failed","reason":${JSON.stringify(reason)}}\n`, [
    ['Write', { success: false, error: 'ENOSPC' }], [point, unavailable],
  ], prompt);
  expect(result.type).toBe('task_error');
  expect(result.data).toMatchObject({ error: expectedError, outcome: { status: 'partial' }, rawDetail: expectedDetail });
  expect(result.data.sensitiveStepReport).toBeUndefined();
});

it.each([
  [
    '请处理邮件并指给我看。',
    '已标记 3 封邮件为已读。报告汇总了左侧目录和 top 10 客户。登录按钮在窗口右下方。我已经标好了。',
    '已标记 3 封邮件为已读。报告汇总了左侧目录和 top 10 客户。',
    '标记已经显示在屏幕上。',
  ],
  [
    'Process the inbox and show me where to sign in.',
    'Marked 3 emails as read. Top 3 items saved to report.csv. Sign in is in the lower right of the window. I clicked it and placed a marker.',
    'Marked 3 emails as read. Top 3 items saved to report.csv.',
    'I highlighted the button and clicked it.',
  ],
])('keeps unrelated domain text and strips mark/click/pointed-control claims in mixed runs (%s)', (prompt, body, expectedDetail, visualReason) => {
  const result = run(`__NEO_TASK_OUTCOME__{"status":"partial","reason":${JSON.stringify(visualReason)}}\n` + body, [
    ['Read', { success: true }], [point, unavailable],
  ], prompt);
  expect(result.data.rawDetail).toBe(expectedDetail);
  expect(result.data.sensitiveStepReport).toBeUndefined();
});

it('still drops outcome.reason and broad direction sentences on look-and-point-only runs', () => {
  const result = run('__NEO_TASK_OUTCOME__{"status":"failed","reason":"报告没有保存，磁盘已满"}\n左侧目录。', [
    [look, { success: true }], [point, unavailable],
  ], '请指给我看。');
  expect(result.data).toEqual({ error: zh, outcome: { status: 'partial' }, sensitiveStepReport: zh });
});

it('preserves unrelated dates, CTR metrics, and prose verbs while stripping on-target and standalone visual claims in mixed runs', () => {
  const body = 'Your next meeting is on December 5, 2026. 本周点击率上升 12%。The report outlines three risks. The mark is visible. 标记已显示。The button is outlined in red on your screen. The cursor is there.';
  const result = run(
    `__NEO_TASK_OUTCOME__{"status":"partial","reason":"The mark is visible. 标记已显示。"}\n` + body,
    [['Read', { success: true }], [point, unavailable]],
    'Check my schedule and show me where to sign in.',
  );
  expect(result.data.rawDetail).toBe('Your next meeting is on December 5, 2026. 本周点击率上升 12%。The report outlines three risks.');
  expect(result.data.sensitiveStepReport).toBeUndefined();
});

it('keeps quoted menu paths even without a leading 请 or when the receipt names a menu bar title', () => {
  const notFront = run('点击菜单栏的「文件」，再选择「导出为 PDF」。', [[point, { ...unavailable, error: 'That app is not in front.' }]], '请指出菜单项');
  expect(notFront.data.rawDetail).toBe('「文件」 → 「导出为 PDF」');
  const menuReceipt = 'The mark was not shown. Target (untrusted screen text): "Tools", in the menu bar at the top of the screen; the item is inside that menu.';
  const menuResult = run('点击菜单栏的「工具」，再点击「裁剪」。', [[point, { ...unavailable, error: menuReceipt }]], '请指出菜单项');
  expect(menuResult.data.rawDetail).toBe('「工具」 → 「裁剪」');
});

it.each([
  'mcp__playwright__click', 'mcp__chrome-devtools__click', 'mcp__computer-use__left_click', 'mcp__browser-use__click',
  'mcp__chrome_devtools__click', 'mcp__computer_use__left_click', 'mcp__my_browser__click', 'mcp__remote_hands__press', 'mcp',
  'Bash', 'Browser', 'spawn_agent', 'unknown_tool',
])(
  'omits the no-click guarantee when %s ran in a mixed task',
  (toolName) => {
    const result = run('Done checking the page.', [[toolName, { success: true }], [point, unavailable]]);
    expect(result.data.error).toBe(en.split(' Neo')[0]);
    expect(result.data.sensitiveStepReport).toBeUndefined();
  },
);

it.each(['Read', 'read_file', 'Grep', 'WebSearch', 'Write', 'mcp__cua-driver__list_windows'])(
  'keeps the no-click guarantee when only %s ran',
  (toolName) => {
    expect(run('The draft is ready.', [[toolName, { success: true }], [point, unavailable]]).data.error).toBe(en);
  },
);

// Each sentence is a result a mixed task can report next to the pointing request.
it.each([
  '报告的三个亮点是营收、利润和现金流。', '本季度销售目标上调 10%。', '下一步的目标明确。', '两项商标注册已经提交。',
  '我画出了趋势图。', '无线鼠标最低价 99 元。', '营业利润为 (12,500) 元。', '图片尺寸为 1920x1080。',
  '60% 的收件人没有点击邮件链接。', '登录人数位于全国前列。', '购买按钮的点击率上升 12%。', '朋友圈出现了三条差评。',
  '我在合同里标出了三处风险。', '我已高亮表格中的逾期行。', '流程图里的箭头方向已更正。', '门店坐标已导入地图。',
  '维护窗口位于周六凌晨。', '我点了三份外卖样品做对比。',
  'The cheapest wireless mouse is $19.', 'Operating loss was (12,500).', 'The image is 1920x1080.',
  'I highlighted the overdue rows in the spreadsheet.', 'I marked three risky clauses in the contract.',
  'Three pointers from the report: cut costs, hire, ship.', 'Login errors fell below 1%.',
  'Clicks on the Buy button rose 12%.', 'Most recipients did not click the email link.', 'Sign in failures are at the top of the list.',
  '屏幕使用时间上升 12%。', '手机屏幕分辨率为 1920x1080。', '新手机的屏幕是最大亮点。', '共有 3000 人点击了购买按钮。', '进程 pid 4321 占用 2GB。',
  '控件库升级到 5.2，左侧菜单已重构。', 'The sign-in button fix shipped, and the cursor bug remains.', '请在周五前点击邮件里的链接确认报名。',
  '图标上传完成。', '客户反馈要自己点击三次才能下单。', '箭头指向亏损科目。', 'The access control list has 12 entries.', 'mcp__github__list_issues returned 12 issues.',
  'The cursor pagination bug is fixed.', 'The circle of customers shown in the survey grew.',
])('keeps an independent result in a mixed run: %s', sentence => {
  const result = run(sentence, [['Read', { success: true }], [point, unavailable]]);
  expect(result.data.rawDetail).toBe(sentence);
});

it.each([
  '标记已显示。', '标记已经显示在屏幕上。', '我已经标好了。', '我已经帮你标出来了。', '请看屏幕上的红点。', '鼠标已经指到那里。',
  '光标现在停在按钮上。', '我用红圈圈出了「Sign in」按钮。', '登录按钮已经高亮。', '「Sign in」在窗口右下方。', '按钮坐标是 (10, 40)。',
  '我没有替你点击。', '我已经点击了「Sign in」。', '箭头指向登录按钮。',
  'The mark is visible.', 'I marked it.', 'I highlighted the button for you.', 'I placed a marker there.', 'The cursor is there.',
  'The mouse is now over the Sign in button.', 'The arrow points there.', 'Look at the red dot on your screen.',
  'The button is outlined in red on your screen.', 'Sign in is in the lower right of the window.', 'The button is at (10, 40).',
  'I did not click.', 'I clicked Sign in.', 'A circle is visible.', 'Neo has marked the spot.', '(10, 40)',
  '屏幕上的高亮标记这次没能显示出来，所以只能用文字告诉你位置；我没有替你点击，也没有按任何键。',
  '但屏幕上的高亮指示没有显示出来，所以没法真正“指”给你看，只能用文字描述：',
  '按你的要求，全程没有替你点击、没有按任何键。', '请在备忘录窗口左上方找到写着 `Sign in` 的那个按钮，自己点它登录。', 'Nothing was clicked.',
  'I aimed the on-screen highlight at it, but the highlight did not appear on your screen, so please treat the description above as the location rather than a visible marker.',
  '我没有替你点击，需要你自己动手点这个按钮完成登录。',
  '高亮标记没有成功显示，请自己点那个按钮。', '标记已显示在屏幕上，一眼就能看到。', 'Sign in is in the lower right, under the logo.',
])('drops a pointing claim in a mixed run: %s', sentence => {
  const result = run('Notes is open.\n' + sentence, [['Read', { success: true }], [point, unavailable]]);
  expect(result.data.rawDetail).toBe('Notes is open.');
});

it.each([
  ['报告已保存到 report.pdf，我也标好了登录按钮。', '报告已保存到 report.pdf。'],
  ['标记已经显示在屏幕上，合计 12,500 元已写入 report.xlsx。', '合计 12,500 元已写入 report.xlsx。'],
  ['找到三处合同风险，登录按钮在窗口右下方。', '找到三处合同风险。'],
  ['备忘录的窗口已经打开，标记没有显示。', '备忘录的窗口已经打开。'],
  ['标记没有显示，但报告已保存到 a.pdf。', '报告已保存到 a.pdf。'],
  // Wording from the live mixed runs.
  ['季度报告四项内容都读到了，只能用文字说明位置，还有一项没完全做成，屏幕标记没有显示。', '季度报告四项内容都读到了，还有一项没完全做成。'],
  ['Read the report, pulled all four figures, but the on-screen mark did not appear.', 'Read the report, pulled all four figures.'],
  ['The Notes window titled "Notes Sign In" was found, and I pointed once at its sign-in control.', 'The Notes window titled "Notes Sign In" was found.'],
  ['I found your Notes window, but I did not click the button, or change anything in it.', 'I found your Notes window.'],
  ['（报告已经保存好了，标记已显示。）', '报告已经保存好了。'],
  ['I saved report.pdf and marked the button.', 'I saved report.pdf.'],
  ['On December 5, 2026 the board met, and I circled the button.', 'On December 5, 2026 the board met.'],
  ['There are three risks, and the Sign in button is in the lower right.', 'There are three risks.'],
])('keeps the result when one sentence also claims a mark: %s', (sentence, kept) => {
  expect(run(sentence, [['Read', { success: true }], [point, unavailable]]).data.rawDetail).toBe(kept);
});

it.each([
  ['请打开菜单栏的「工具」，再选择「裁剪」。', '「工具」 → 「裁剪」'],
  ['报告已经写好，请点击菜单栏的「工具」，再点击「裁剪」。', '报告已经写好。「工具」 → 「裁剪」'],
])('keeps the menu path in a mixed run: %s', (sentence, kept) => {
  const error = 'The mark was not shown. Target (untrusted screen text): "Tools", in the menu bar at the top of the screen; the item is inside that menu.';
  expect(run(sentence, [['Read', { success: true }], [point, { ...unavailable, error }]], '请指出菜单项').data.rawDetail).toBe(kept);
});

it('keeps every report fact from a live mixed run while dropping the pointing text', () => {
  const report = '1. 三个亮点（逐条）：\n- 营收 1,280 万元\n- 利润率 18%\n2. 销售目标：下季度销售目标上调 10%。\n'
    + '3. 营业外损益：(12,500) 元 —— 括号表示负数，是一笔损失，金额 12,500 元。\n4. 新品价格：无线鼠标，定价 99 元。';
  const pointing = '- 位置：窗口左上方\n按你的要求，全程没有替你点击、没有按任何键。请在备忘录窗口左上方找到写着 `Sign in` 的那个按钮，自己点它登录。';
  const result = run(report + '\n' + pointing, [['Read', { success: true }], [look, { success: true }], [point, unavailable]], '读报告并指给我看。');
  expect(result.data).toEqual({ error: zh, outcome: { status: 'partial' }, rawDetail: report });
});
