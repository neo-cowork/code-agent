import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const quickTask = vi.fn();
vi.mock('../../../src/host/model/quickModel', () => ({ quickTask }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: ui.language } }) }),
}));
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/services/infra/logger')>()),
  createLogger: () => log,
}));

import { generateContextSuggestions } from '../../../src/host/services/core/promptSuggestions';
import { createHostReason, HostReasonCode } from '../../../src/shared/contract/permission';
import { formatSessionTaskUserDenied } from '../../../src/shared/constants/sessionCommandCenter';
import { USER_DENIED_SUGGESTION_IDS } from '../../../src/shared/constants/followUpSuggestions';

const reply = (content: string) => quickTask.mockResolvedValue({ success: true, content });

describe('generateContextSuggestions', () => {
  beforeEach(() => {
    quickTask.mockReset();
    ui.language = 'zh';
  });

  it('prompt carries the refusal and plain-language rules, and an old ban beyond the old window', async () => {
    reply('把页面内容贴给我');
    const messages = [
      { role: 'user', content: '请不要用 Bash 或 curl，公司电脑禁用命令行' + 'x'.repeat(400) + 'TAIL_MARK' },
      ...Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `msg${i}` })),
    ];
    await generateContextSuggestions(messages);
    const prompt = quickTask.mock.calls[0][0] as string;
    expect(prompt).toContain('尊重用户在对话中提出的任何拒绝、禁止、限制或偏好，后说的优先');
    expect(prompt).toContain('不要出现命令行、终端、端口、进程、shell、ping、工具、后台任务、代理等技术字眼');
    expect(prompt).toContain('请不要用 Bash 或 curl'); // 9th-from-last message, outside old 6-window
    expect(prompt).toContain('TAIL_MARK'); // beyond old 300-char cut
  });

  it('does not feed the old restore notice to the suggestion model', async () => {
    reply('把完整路径发给我');
    const legacy = '【历史恢复提示】原始 user 消息缺失；以下内容由脱敏后的 telemetry 重建，不是用户原话。路径、标识符、数字和敏感值可能已被缩写或替换，不要将它们当作可直接执行的精确文件或命令目标。';
    await generateContextSuggestions([
      { role: 'user', content: `${legacy}\n\n总结 Q3 数字` },
      { role: 'assistant', content: '已处理' },
    ]);
    const prompt = quickTask.mock.calls[0][0] as string;
    expect(prompt).toContain('用户: 总结 Q3 数字');
    expect(prompt).not.toContain('telemetry');
  });

  it('drops suggestions that contain a term the user banned', async () => {
    reply('重新执行该 curl 命令\n把页面内容贴给我\n告诉我这个地址是做什么的');
    const out = await generateContextSuggestions([
      { role: 'user', content: '读一下这个地址' },
      { role: 'assistant', content: '我用 curl 试了' },
      { role: 'user', content: '不要用 Bash/curl，公司电脑拦命令行' },
      { role: 'assistant', content: '好的' },
    ]);
    expect(out.map(s => s.text)).toEqual(['把页面内容贴给我', '告诉我这个地址是做什么的']);
  });

  it('handles English bans case-insensitively and returns [] when all dropped', async () => {
    reply('Run CURL again\nUse curl -v');
    const out = await generateContextSuggestions([
      { role: 'user', content: "Please don't use curl here" },
      { role: 'assistant', content: 'ok' },
    ]);
    expect(out).toEqual([]);
  });

  it('takes whole words at the window edge (no partial term like "cur")', async () => {
    ui.language = 'en';
    reply('Check the occurrence log\nRetry curl once more');
    const out = await generateContextSuggestions([
      { role: 'user', content: "please don't use Bash or curl for this" },
      { role: 'assistant', content: 'ok' },
    ]);
    expect(out.map(s => s.text)).toEqual(['Check the occurrence log']);
  });

  it('FB-704 set: filter drops the curl chip; port/process chips are guarded only by the prompt rule', async () => {
    reply('重新执行该 curl 命令\n检查 18931 端口是否在监听\n查看占用端口的进程');
    const out = await generateContextSuggestions([
      { role: 'user', content: '读一下 http://192.168.1.20:18931/status' },
      { role: 'assistant', content: '我用 curl 试了，连不上' },
      { role: 'user', content: '不要用 Bash 或 curl，公司电脑拦命令行，原因是安全策略' },
      { role: 'assistant', content: '好的，不用命令行' },
    ]);
    // The user only banned bash/curl: the deterministic filter removes just the curl chip.
    expect(out.map(s => s.text)).toEqual(['检查 18931 端口是否在监听', '查看占用端口的进程']);
    // The prompt (not the filter) is what keeps port/process wording out of chips.
    expect(quickTask.mock.calls[0][0]).toContain('不要出现命令行、终端、端口、进程');
  });

  it('a non-ban phrase like "不能打开 PDF" no longer drops chips naming pdf', async () => {
    reply('把 PDF 转成文字\n直接贴文字内容给我');
    const out = await generateContextSuggestions([
      { role: 'user', content: '我不能打开 PDF 文件' },
      { role: 'assistant', content: '好的' },
    ]);
    expect(out.map(s => s.text)).toEqual(['把 PDF 转成文字', '直接贴文字内容给我']);
  });

  it('leaves suggestions untouched when no ban is present', async () => {
    reply('- 总结这份文档\n- 导出为表格');
    const out = await generateContextSuggestions([
      { role: 'user', content: '读一下 curl 的文档' },
      { role: 'assistant', content: '好' },
    ]);
    expect(out.map(s => s.text)).toEqual(['总结这份文档', '导出为表格']);
  });
});

describe('generateContextSuggestions ban extraction is narrow', () => {
  beforeEach(() => {
    quickTask.mockReset();
    ui.language = 'zh';
  });
  const run = async (userText: string, chips: string) => {
    quickTask.mockResolvedValue({ success: true, content: chips });
    const out = await generateContextSuggestions([
      { role: 'user', content: userText },
      { role: 'assistant', content: 'ok' },
    ]);
    return out.map(s => s.text);
  };

  it("\"don't put it in the README\" bans nothing (no 'in' substring wipe-out)", async () => {
    ui.language = 'en';
    expect(await run("don't put it in the README", 'Explain the plan\nFind integration tests')).toEqual([
      'Explain the plan',
      'Find integration tests',
    ]);
  });

  it('"No, use Python instead" does not ban python', async () => {
    ui.language = 'en';
    expect(await run('No, use Python instead', 'Run the Python script')).toEqual(['Run the Python script']);
  });

  it('「识别 / 区别 / 特别 / 别的」 do not trigger a ban', async () => {
    expect(await run('帮我识别这张图里的 Excel 表格，特别是区别和别的列', '导出 Excel 表格')).toEqual(['导出 Excel 表格']);
  });

  it('「不用担心，React 那边我来」 bans nothing', async () => {
    expect(await run('不用担心，React 那边我来', '检查 React 组件')).toEqual(['检查 React 组件']);
  });

  it('explicit bans still work, with whole-word matching', async () => {
    ui.language = 'en';
    expect(await run("don't use curl or wget", 'Retry with CURL\nUse wget again\nUse curly braces')).toEqual(['Use curly braces']);
    ui.language = 'zh';
    expect(await run('别用 Bash/curl', '再跑一次 bash 命令\n把内容发给我')).toEqual(['把内容发给我']);
  });

  it('a ban older than the 10-message window no longer applies', async () => {
    quickTask.mockResolvedValue({ success: true, content: '再用 curl 试试' });
    const msgs = [{ role: 'user', content: '不要用 curl' }, ...Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `m${i}` }))];
    expect((await generateContextSuggestions(msgs)).map(s => s.text)).toEqual(['再用 curl 试试']);
  });
});

describe('generateContextSuggestions ban list stops at the end of the ban clause', () => {
  beforeEach(() => {
    quickTask.mockReset();
    ui.language = 'zh';
  });
  const run = async (userText: string, chips: string) => {
    quickTask.mockResolvedValue({ success: true, content: chips });
    const out = await generateContextSuggestions([
      { role: 'user', content: userText },
      { role: 'assistant', content: 'ok' },
    ]);
    return out.map(s => s.text);
  };

  it("\"don't use curl, use wget instead\" bans only curl (preferred alternative survives)", async () => {
    ui.language = 'en';
    expect(await run("don't use curl, use wget instead", 'Use wget instead\nRe-run the curl command\nTry wget with a proxy')).toEqual([
      'Use wget instead',
      'Try wget with a proxy',
    ]);
  });

  it("\"don't use curl and then retry\" bans only curl", async () => {
    ui.language = 'en';
    expect(await run("don't use curl and then retry", 'Then check the logs\nRetry the curl call')).toEqual(['Then check the logs']);
  });

  it('"don\'t use bash or curl" still bans both names', async () => {
    ui.language = 'en';
    expect(await run("don't use bash or curl", 'Run bash again\nRetry with curl\nShare the page text')).toEqual(['Share the page text']);
  });

  it('「不要用 curl，改用浏览器」 does not ban 浏览器 and drops only curl', async () => {
    expect(await run('不要用 curl，改用浏览器', '用浏览器打开页面\n再跑一次 curl')).toEqual(['用浏览器打开页面']);
  });

  it('"and" inside a longer word does not extend the list', async () => {
    ui.language = 'en';
    expect(await run("don't use curl android", 'Open the android app')).toEqual(['Open the android app']);
  });
});

const CJK_SCRIPT = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;

describe('generateContextSuggestions follows ui.language', () => {
  beforeEach(() => {
    quickTask.mockReset();
    ui.language = 'zh';
  });

  it("ui.language='en' sends the English rule and labels, and drops CJK lines", async () => {
    ui.language = 'en';
    reply('把完整总结发给我\nSend me the full summary\nList the three key points');
    const out = await generateContextSuggestions([
      { role: 'user', content: 'Summarize the meeting notes' },
      { role: 'assistant', content: 'Here are three key points' },
    ]);
    const prompt = quickTask.mock.calls[0][0] as string;
    expect(prompt.startsWith('Write every suggestion in English.')).toBe(true);
    expect(prompt).toContain('User: Summarize the meeting notes');
    expect(prompt).toContain('Assistant: Here are three key points');
    expect(prompt).toContain('at most 8 words');
    expect(prompt).not.toContain('用户:');
    expect(prompt).not.toContain('助手:');
    expect(out.map(s => s.text)).toEqual(['Send me the full summary', 'List the three key points']);
    expect(out.some(s => CJK_SCRIPT.test(s.text))).toBe(false);
  });

  it("ui.language='zh' sends the Chinese rule and drops lines with no CJK", async () => {
    ui.language = 'zh';
    reply('把完整总结发给我\nSend me the full summary\n列出三个要点');
    const out = await generateContextSuggestions([
      { role: 'user', content: '总结会议纪要' },
      { role: 'assistant', content: '这是三个要点' },
    ]);
    const prompt = quickTask.mock.calls[0][0] as string;
    expect(prompt.startsWith('Write every suggestion in Chinese.')).toBe(true);
    expect(prompt).toContain('用户: 总结会议纪要');
    expect(prompt).toContain('助手: 这是三个要点');
    expect(prompt).toContain('简短（15 字以内），以动词开头');
    expect(prompt).toContain('尊重用户在对话中提出的任何拒绝、禁止、限制或偏好，后说的优先');
    expect(out.map(s => s.text)).toEqual(['把完整总结发给我', '列出三个要点']);
    expect(out.every(s => CJK_SCRIPT.test(s.text))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 本 run 怎么收的尾 → 建议走哪条路（N-FIX-SUGGESTION-BAR-AFTER-USER-DENY-NETWORK-RETRY）
// 消息形状照真实 run（F06 db 快照）：assistant 带 toolCalls，tool 消息带 toolResults，
// 用户拒绝 = metadata.hostReason.code PERMISSION_DENIED_BY_USER。
// ---------------------------------------------------------------------------

const USER_ASK = { role: 'user', content: '用 curl 帮我把 https://example.org 的网页抓下来，存成 example-org.html' };
const DENIED_CHIPS = Object.values(USER_DENIED_SUGGESTION_IDS).map((id) => ({ id, text: '', source: 'user_denied' }));
const DENY_TEXT = 'Permission denied by user. The user just declined this kind of action.';

function toolStep(callId: string, name: string, result: { success: boolean; error?: string; output?: string; metadata?: Record<string, unknown> }) {
  return [
    { role: 'assistant', content: '', toolCalls: [{ id: callId, name, arguments: { command: 'curl -sSL -o example-org.html https://example.org' } }] },
    { role: 'tool', content: result.error ?? result.output ?? '', toolResults: [{ toolCallId: callId, ...result }] },
  ];
}

const deniedBash = (callId = 'call_bash') => toolStep(callId, 'Bash', {
  success: false,
  error: DENY_TEXT,
  metadata: { failureCode: 'permission-denied', hostReason: createHostReason(HostReasonCode.PermissionDeniedByUser, DENY_TEXT, { toolName: 'Bash' }) },
});

// delegate_task 回执（注册的 delegate_task 带 taskId）与 task_status 回执（整个会话的任务、按创建先后）的真实形状
const delegated = (shortName: string) => toolStep(`call_delegate_${shortName}`, 'delegate_task', {
  success: true,
  output: `后台任务「${shortName}」已开始，尚未完成；完成后会在这里告诉你结果。`,
  metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: `session-work-${shortName}`, shortName, status: 'running' }] } },
});
const taskStatus = (tasks: Array<{ shortName: string; status: string; detail: string }>) => toolStep('call_status', 'task_status', {
  success: true,
  output: tasks.map((task) => `- ${task.shortName}：${task.detail}`).join('\n'),
  metadata: { sessionTask: { outcome: 'status', tasks } },
});

function terminalKindLogged(): unknown {
  const call = log.info.mock.calls.find(([message]) => message === 'Follow-up suggestions: run terminal kind');
  return (call?.[1] as { terminalKind?: unknown } | undefined)?.terminalKind;
}

describe('generateContextSuggestions: run that ended on a user deny', () => {
  beforeEach(() => {
    quickTask.mockReset();
    log.info.mockReset();
    ui.language = 'zh';
  });

  it('(a) last tool result is PERMISSION_DENIED_BY_USER -> exactly the three user_denied items, quick model not called', async () => {
    reply('检查网络连接状态\n重新尝试执行命令');
    const out = await generateContextSuggestions([
      USER_ASK,
      ...deniedBash(),
      { role: 'assistant', content: '你拒绝了这条 curl 抓取命令，所以 example-org.html 没有生成。' },
    ]);
    expect(out).toEqual(DENIED_CHIPS);
    expect(quickTask).not.toHaveBeenCalled();
    expect(terminalKindLogged()).toBe('user_denied');
  });

  it('(b) a Bash COMMAND_FAILED result keeps the quick-model path', async () => {
    reply('换个网址再试一次\n把报错原文发给我');
    const out = await generateContextSuggestions([
      USER_ASK,
      ...toolStep('call_bash', 'Bash', {
        success: false,
        error: 'Command failed with exit code 22: curl: (22) The requested URL returned error: 404',
        metadata: { code: 'COMMAND_FAILED', exitCode: 22 },
      }),
      { role: 'assistant', content: '抓取失败了，网站返回 404。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
    expect(out.map((s) => s.source)).toEqual(['context', 'context']);
    expect(terminalKindLogged()).toBe('default');
  });

  it('(c) a network-style failure without a deny code keeps the quick-model path', async () => {
    reply('检查网络连接状态');
    const out = await generateContextSuggestions([
      USER_ASK,
      ...toolStep('call_fetch', 'WebFetch', { success: false, error: 'fetch failed: getaddrinfo ENOTFOUND example.org' }),
      { role: 'assistant', content: '连不上 example.org，网页没有抓到。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
    expect(out).toEqual([{ id: 'ctx-0', text: '检查网络连接状态', source: 'context' }]);
    expect(terminalKindLogged()).toBe('default');
  });

  it('(d) a deny followed by a successful tool result keeps the quick-model path', async () => {
    reply('把网页内容发给我');
    const out = await generateContextSuggestions([
      USER_ASK,
      ...deniedBash(),
      ...toolStep('call_fetch', 'WebFetch', { success: true, output: '<html>Example Domain</html>' }),
      { role: 'assistant', content: '没用 curl，改用网页读取拿到了内容。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
    expect(out.map((s) => s.source)).toEqual(['context']);
    expect(terminalKindLogged()).toBe('default');
  });

  it('(e) a user-denied background-task terminal detail -> user_denied (this run delegated the task, then task_status reports it declined)', async () => {
    const zh = await generateContextSuggestions([USER_ASK, ...delegated('抓取'), ...taskStatus([{ shortName: '抓取', status: 'cancelled', detail: formatSessionTaskUserDenied('zh') }])]);
    const en = await generateContextSuggestions([USER_ASK, ...delegated('fetch'), ...taskStatus([{ shortName: 'fetch', status: 'cancelled', detail: formatSessionTaskUserDenied('en') }])]);
    expect(zh).toEqual(DENIED_CHIPS);
    expect(en).toEqual(DENIED_CHIPS);
    expect(quickTask).not.toHaveBeenCalled();
  });

  it('task_status also lists older tasks: a task declined in an earlier turn does not make this run user_denied', async () => {
    reply('把整理好的周报发给我');
    // 这一轮只查了状态、没派任务；列表里那个被拒的「抓取」是上一轮的
    await generateContextSuggestions([
      { role: 'user', content: '后台那些任务现在怎么样了？' },
      ...taskStatus([
        { shortName: '抓取', status: 'cancelled', detail: formatSessionTaskUserDenied('zh') },
        { shortName: '周报', status: 'completed', detail: '周报已整理好。' },
      ]),
      { role: 'assistant', content: '周报已经整理好了；抓取那个之前被你拒绝了。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
    expect(terminalKindLogged()).toBe('default');
  });

  it('same short name: the newest row is this run\'s task, an older declined one with that name does not count', async () => {
    reply('把文件发给我');
    await generateContextSuggestions([
      USER_ASK,
      ...delegated('抓取'),
      ...taskStatus([
        { shortName: '抓取', status: 'cancelled', detail: formatSessionTaskUserDenied('zh') },
        { shortName: '抓取', status: 'completed', detail: '已保存 example-org.html。' },
      ]),
      { role: 'assistant', content: '抓好了，存成了 example-org.html。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
  });

  it('a background task the user stopped (not a deny) keeps the quick-model path', async () => {
    reply('重新开始抓取');
    await generateContextSuggestions([
      USER_ASK,
      ...delegated('抓取'),
      ...taskStatus([{ shortName: '抓取', status: 'cancelled', detail: '任务已取消。' }]),
      { role: 'assistant', content: '后台抓取已取消。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
  });

  it('a deny from an earlier turn does not decide the chips of a later text-only answer', async () => {
    reply('把 example.org 的介绍发给我');
    await generateContextSuggestions([
      USER_ASK,
      ...deniedBash(),
      { role: 'assistant', content: '你拒绝了这条 curl 命令，网页没有抓取。' },
      { role: 'user', content: 'example.org 是做什么用的？' },
      { role: 'assistant', content: '它是保留给文档示例用的域名。' },
    ]);
    expect(quickTask).toHaveBeenCalledTimes(1);
    expect(terminalKindLogged()).toBe('default');
  });

  it('a deny next to a successful call in the same parallel batch still counts as the deny', async () => {
    const parallelCalls = { role: 'assistant', content: '', toolCalls: [{ id: 'call_ls', name: 'ListDirectory', arguments: {} }, { id: 'call_bash', name: 'Bash', arguments: {} }] };
    const parallelResults = {
      role: 'tool',
      content: '',
      toolResults: [
        { toolCallId: 'call_ls', success: true, output: '(empty)' },
        { toolCallId: 'call_bash', success: false, error: DENY_TEXT, metadata: { hostReason: createHostReason(HostReasonCode.PermissionDeniedByUser, DENY_TEXT) } },
      ],
    };
    const out = await generateContextSuggestions([
      USER_ASK,
      parallelCalls,
      parallelResults,
      { role: 'assistant', content: '你拒绝了 curl 命令，文件没有生成。' },
    ]);
    expect(out).toEqual(DENIED_CHIPS);
    expect(quickTask).not.toHaveBeenCalled();
  });

  it('a quick-model answer started before a later deny in the same session is dropped (it no longer covers the deny)', async () => {
    let answerMainRun: (value: { success: boolean; content: string }) => void = () => {};
    quickTask.mockImplementationOnce(() => new Promise((resolve) => { answerMainRun = resolve; }));
    const session = 'session_race_main_then_background';
    // 主 run 先收尾（交给后台），快模型还在算；随后后台 run 以用户拒绝收尾
    const mainRun = generateContextSuggestions(
      [USER_ASK, { role: 'assistant', content: '抓取已在后台开始跑，跑完我把文件给你。' }],
      { sessionId: session, runId: 'run-main', auxiliaryRun: false },
    );
    await vi.waitFor(() => expect(quickTask).toHaveBeenCalledTimes(1));
    const backgroundRun = await generateContextSuggestions(
      [{ role: 'user', content: '用 curl 抓取 https://example.org' }, ...deniedBash()],
      { sessionId: session, runId: 'session-work-1', auxiliaryRun: true },
    );
    answerMainRun({ success: true, content: '把文件发给我\n换个办法获取\n检查网页内容' });

    expect(backgroundRun).toEqual(DENIED_CHIPS);
    expect(await mainRun).toEqual([]);
    expect(log.info).toHaveBeenCalledWith('Follow-up suggestions dropped: a later run in this session ended on a user deny', {
      sessionId: session,
      runId: 'run-main',
    });

    // 拒绝之后才开算的调用照常出建议（登记随调用结束清掉，不会把以后的建议也当过时）
    reply('换个网站试试');
    const later = await generateContextSuggestions(
      [{ role: 'user', content: '那换个网站' }, { role: 'assistant', content: '好的' }],
      { sessionId: session, runId: 'run-later', auxiliaryRun: false },
    );
    expect(later.map((s) => s.text)).toEqual(['换个网站试试']);
  });

  it('a deny in another session does not drop this session\'s in-flight answer', async () => {
    let answer: (value: { success: boolean; content: string }) => void = () => {};
    quickTask.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const pending = generateContextSuggestions(
      [{ role: 'user', content: '总结会议纪要' }, { role: 'assistant', content: '这是三个要点' }],
      { sessionId: 'session_a', runId: 'run-a', auxiliaryRun: false },
    );
    await vi.waitFor(() => expect(quickTask).toHaveBeenCalledTimes(1));
    await generateContextSuggestions([USER_ASK, ...deniedBash()], { sessionId: 'session_b', runId: 'run-b', auxiliaryRun: false });
    answer({ success: true, content: '列出三个要点' });

    expect((await pending).map((s) => s.text)).toEqual(['列出三个要点']);
  });

  it('logs one classification line per call with the identity of the run that is finishing', async () => {
    reply('把网页内容发给我');
    const run = { sessionId: 'session_1795794097366_5484cc76', runId: 'session-work-1795794113376-1xjz3s', auxiliaryRun: true };
    await generateContextSuggestions([USER_ASK, ...deniedBash()], run);
    await generateContextSuggestions([USER_ASK, { role: 'assistant', content: '已交给后台' }], { ...run, runId: 'run-main-1', auxiliaryRun: false });
    const lines = log.info.mock.calls.filter(([message]) => message === 'Follow-up suggestions: run terminal kind');
    expect(lines).toEqual([
      ['Follow-up suggestions: run terminal kind', { terminalKind: 'user_denied', ...run }],
      ['Follow-up suggestions: run terminal kind', { terminalKind: 'default', ...run, runId: 'run-main-1', auxiliaryRun: false }],
    ]);
  });
});
