import { describe, expect, it } from 'vitest';
import { resolveStoppedTaskOutcome } from '../../../../src/host/services/commandCenter/sessionTaskStopConclusion';

const CLOSED = '<tool_call><function=Browser><parameter=action>type</parameter><parameter=targetRef>tref_snapshot_example_23</parameter><parameter=text>Tauri</parameter></function></tool_call>';
const UNCLOSED = '<tool_call><function=Browser><parameter=action>type</parameter><parameter=text>Tauri';
const PAGE = '「Example Domain」';

describe('resolveStoppedTaskOutcome markup-only browser conclusion', () => {
  it.each([
    ['closed tool_call', CLOSED],
    ['unclosed tool_call', UNCLOSED],
  ])('%s is unfinished and names the last page', (_label, detail) => {
    const outcome = resolveStoppedTaskOutcome({ status: 'completed', detail, lastUrl: PAGE });
    expect(outcome).toMatchObject({ status: 'failed', kind: 'no_conclusion' });
    expect(outcome.notice).toBe(outcome.detail);
    expect(outcome.detail).toContain('没有留下最终结果');
    expect(outcome.detail).toContain('继续');
    expect(outcome.detail).toContain(`最后停留在页面${PAGE}`);
    expect(outcome.detail).not.toMatch(/tool_call|function=|targetRef/);
  });

  it('keeps prose around a tool_call as a completed conclusion', () => {
    const outcome = resolveStoppedTaskOutcome({
      status: 'completed',
      detail: `页面标题是 Example Domain。\n${CLOSED}`,
      lastUrl: PAGE,
    });
    expect(outcome).toEqual({ status: 'completed', detail: '页面标题是 Example Domain。' });
  });

  it('leaves an ordinary conclusion completed', () => {
    expect(resolveStoppedTaskOutcome({
      status: 'completed',
      detail: '  页面标题是 Example Domain。  ',
    })).toEqual({ status: 'completed', detail: '页面标题是 Example Domain。' });
  });

  it('does not append markup-only leftovers onto a step-cap sentence', () => {
    const outcome = resolveStoppedTaskOutcome({
      status: 'completed',
      detail: CLOSED,
      lastUrl: PAGE,
      stepCap: { max: 8 },
    });
    expect(outcome.kind).toBe('step_cap');
    expect(outcome.status).toBe('failed');
    expect(outcome.detail).toContain('第 8 步（上限 8 步）');
    expect(outcome.detail).toContain(`最后停留在页面${PAGE}`);
    expect(outcome.detail).not.toMatch(/tool_call|function=/);
    expect(outcome.notice).toBe(outcome.detail);
  });
});

it.each([
  { stepCap: { max: 8 }, kind: 'step_cap' },
  { stepCap: undefined, kind: 'no_conclusion' },
])('uses generic retry advice without a last page ($kind)', ({ stepCap, kind }) => {
  const outcome = resolveStoppedTaskOutcome({ status: 'completed', detail: '', stepCap });
  expect(outcome).toMatchObject({ status: 'failed', kind });
  expect(outcome.notice).toBe(outcome.detail);
  expect(outcome.notice).not.toContain('网站');
  expect(outcome.notice).toContain('或者把任务缩小一些再试一次');
});

const REAL_FAILED_ROWS = [
  '抓取失败了，没有任何定价内容可以总结——我不会编造要点。\n**请求的地址**：x',
  '**任务未能完成：定价表没有抓到，因此没有 3 条要点可交付。**\n- 抓取失败原因：DNS 直接失败。',
  '**任务未完成——页面打不开，没有任何定价表内容。**\n原因：域名无法解析。',
  '没能取到显示名称',
];

it('notice keeps only the first conclusion line, plain text; detail keeps the full cleaned text', () => {
  const outcome = resolveStoppedTaskOutcome({
    status: 'completed',
    detail: '**结论：抓取失败，没有拿到页面内容。**\n1. 直接访问 → `Failed to fetch URL: fetch failed`',
  });
  expect(outcome.notice).toBe('这个后台任务没有完成你交代的事，下面是它留下的说明：结论：抓取失败，没有拿到页面内容。');
  expect(outcome.detail).toContain('Failed to fetch URL');
  expect(outcome.notice).not.toContain('Failed to fetch');
});

describe('resolveStoppedTaskOutcome unfinished-opener conclusion', () => {
  it.each([
    '执行失败：连接超时',
    '未能完成：页面需要登录',
    '无法打开页面 https://x.invalid',
    '结论：任务未完成，页面打不开',
    '- **任务失败**',
    'Unable to open the page.',
    'Failed to fetch the pricing table',
    '抓取已实际发起，失败了，没有拿到任何页面内容。',
    '抓取已发起，但是失败了，页面没有内容。',
    '已尝试抓取，没有成功拿到页面。',
    '抓取没能成功，页面内容拿不到，原因很明确：本机没有任何程序在监听 2 号端口。',
    ...REAL_FAILED_ROWS,
  ])('failure prose with completed status becomes failed: %s', (detail) => {
    const outcome = resolveStoppedTaskOutcome({ status: 'completed', detail });
    expect(outcome).toMatchObject({ status: 'failed', kind: 'error' });
    expect(outcome.notice).toContain('这个后台任务没有完成你交代的事，下面是它留下的说明：');
    expect(outcome.detail).toContain('这个后台任务没有完成你交代的事');
    expect(`${outcome.notice}${outcome.detail}`).not.toMatch(/\*\*|__|`/);
    const firstLine = detail.split('\n')[0].replace(/(\*\*|__|`)/g, '').replace(/^[-*+]\s+/, '').trim();
    expect(outcome.notice).toContain(firstLine);
    expect(outcome.detail).toContain(firstLine);
  });

  it.each([
    '页面标题是 Example Domain。',
    '三条要点已整理好。其中一个子页面打不开，已跳过；任务未完成的只有附录。',
    '\n\n已完成。\n无法打开的链接有 1 个。',
    '无法访问英文版，以下是中文版定价页的三条要点：\n1. 基础版 99 元/月',
    '已完成，之前那次失败已修复',
    '已完成，上次没成功的步骤这次补上了。',
    '页面标题是 Example Domain。\n另一次抓取失败了，已重试。',
    '已完成。第二次抓取失败了，已跳过。',
    '未能找到官方折扣说明，但已核对标准价格：专业版 299 元/月。',
  ])('success prose stays completed: %s', (detail) => {
    expect(resolveStoppedTaskOutcome({ status: 'completed', detail }).status).toBe('completed');
  });

  it('markup-only stays failed/no_conclusion', () => {
    expect(resolveStoppedTaskOutcome({ status: 'completed', detail: CLOSED })).toMatchObject({ status: 'failed', kind: 'no_conclusion' });
  });

  it('NEO-045/MIX-01/MIX-06: cancelled marker (even wrapped with unverified lead) becomes cancelled instead of completed', () => {
    expect(resolveStoppedTaskOutcome({
      status: 'completed',
      detail: '这个任务没有完成任何实际操作，下面是它自己写的内容，请核对：\n\n[cancelled]',
    })).toMatchObject({ status: 'cancelled' });

    expect(resolveStoppedTaskOutcome({
      status: 'completed',
      detail: '[approval-withdrawn]',
    })).toMatchObject({ status: 'cancelled' });
  });

  it('NEO-045: stream-interrupted partial answer becomes failed instead of completed', () => {
    const outcome = resolveStoppedTaskOutcome({
      status: 'completed',
      detail: '我现在直接写入离线小游戏：\n\n[连接中断 — 部分回答已保留]',
    });
    expect(outcome).toMatchObject({ status: 'failed', kind: 'error' });
    expect(outcome.notice).toBeTruthy();
  });
});

it.each([
  { status: 'completed', detail: '', stepCap: { max: 8 } },
  { status: 'completed', detail: '' },
  { status: 'completed', detail: '半句话 [连接中断]' },
  { status: 'failed', detail: 'first-byte timeout' },
] as const)('asks for a check before continuing whenever a click or key press was already sent (%o)', (input) => {
  for (const locale of ['zh', 'en'] as const) {
    const [label, check, next] = locale === 'zh'
      ? ['按下 Return 键', '请先看一下目标窗口或页面', '回复「继续」']
      : ['pressed Return', 'check the target window or page first', 'reply "continue"'];
    const { notice = '' } = resolveStoppedTaskOutcome({ ...input, lastUrl: PAGE, sentActions: { labels: [label], locale } });
    expect(notice).toContain(label);
    expect(notice).toContain(PAGE);
    expect(notice.indexOf(check)).toBeGreaterThan(-1);
    expect(notice.indexOf(next)).toBeGreaterThan(notice.indexOf(check));
    expect(notice).not.toMatch(/让它重试|让它接着做/);
    if (locale === 'en') {
      expect(notice).not.toMatch(/\p{Script=Han}/u);
      expect(notice).toContain('stepCap' in input ? 'used all 8 of its steps' : input.status === 'failed' ? 'it ran too long' : 'without a final result');
    }
  }
});

it.each([
  ['任务失败率已降到 0%，报告已交付。', 'completed'],
  ['抓取失败的页面已经全部重试成功。', 'completed'],
  ['上次成功了，但这次提交失败了。', 'failed'],
  ['任务失败，文件没有生成。', 'failed'],
  ['任务失败：上次登录已过期', 'failed'],
  ['无法打开之前的链接', 'failed'],
  ['无法获取上次保存的报表', 'failed'],
  ['任务失败是因为上次登录已过期', 'failed'],
  ['任务失败的原因是网站要求登录', 'failed'],
  ['任务失败，上次登录已过期', 'failed'],
  ['任务未完成，已修复 2 个问题，还剩 3 个', 'failed'],
  ['任务失败，登录问题已解决，但提交按钮点不了', 'failed'],
  ['抓取失败因为网站要求登录', 'failed'],
  ['任务失败原因：网站要求登录', 'failed'],
  ['任务失败原因已修复，结果已交付', 'completed'],
  ['抓取失败（HTTP 403）', 'failed'],
  ['第一次提交失败了，重试后已恢复', 'completed'],
])('scopes a terminal claim to the current result: %s', (detail, expected) => {
  expect(resolveStoppedTaskOutcome({ status: 'completed', detail, requestedFileDelivered: detail.includes('交付') }).status).toBe(expected);
});
