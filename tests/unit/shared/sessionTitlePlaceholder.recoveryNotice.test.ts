// ============================================================================
// N-FIX-TELEMETRY-RECOVERY-NOTICE-RESIDUE-SKILLDRAFT-TITLE — 标题派生入口不吃恢复提示
// sessionTitleSource 是标题侧共用入口：剥前缀后各降级/规则摘要继承，
// 只剩提示的消息视为没有正文（不起标题、不落 Appshot 固定名、保留占位）。
// ============================================================================

import { describe, expect, it, vi } from 'vitest';
import {
  buildSessionTitle,
  deriveFallbackSessionTitle,
  deriveRuleSummaryTitle,
  isProvisionalAutoTitle,
  resolveSessionTitle,
  sessionTitleSource,
} from '../../../src/shared/sessionTitlePlaceholder';

const LEGACY_NOTICE =
  '【历史恢复提示】原始 user 消息缺失；以下内容由脱敏后的 telemetry 重建，不是用户原话。路径、标识符、数字和敏感值可能已被缩写或替换，不要将它们当作可直接执行的精确文件或命令目标。';
const NOTICE_PREFIXED = `${LEGACY_NOTICE}\n\n帮我把三页会议纪要整理成一份周报发给团队`;
const TRUNCATED_RESIDUE = `${LEGACY_NOTICE.slice(0, 60)}...`;
const LEAK = /历史恢复提示|telemetry|重建|脱敏/;

describe('sessionTitleSource strips the recovery notice', () => {
  it('notice-prefixed message yields only the real user text', () => {
    expect(sessionTitleSource(NOTICE_PREFIXED)).toBe('帮我把三页会议纪要整理成一份周报发给团队');
  });

  it('notice-only message yields empty text, never the notice and never the appshot fixed name', () => {
    expect(sessionTitleSource(`${LEGACY_NOTICE}\n\n`)).toBe('');
    expect(sessionTitleSource(LEGACY_NOTICE)).toBe('');
  });

  it('truncated notice residue is dropped entirely', () => {
    expect(sessionTitleSource(TRUNCATED_RESIDUE)).toBe('');
  });

  it('plain messages pass through unchanged', () => {
    expect(sessionTitleSource('普通的第一条消息')).toBe('普通的第一条消息');
  });
});

describe('session titles omit shell commands (FB-2007)', () => {
  const prompt = '请跑 ls -la 看看 Downloads 文件夹里有哪些表格文件';

  it.each([
    [prompt, 'zh', '看看'],
    ['please run ls -la to see which spreadsheets are in Downloads', 'en', 'see which'],
    ['执行一下 grep --ignore-case orders data.csv汇总订单数据', 'zh', '汇总订单数据'],
    ['execute `cat orders.csv` to summarize the orders', 'en', 'summarize'],
    ['List spreadsheets: find -L .; summarize the results', 'en', 'List spreadsheets'],
  ] as const)('keeps the goal of %s across deterministic titles', (input, language, goal) => {
    const titles = [buildSessionTitle(input), deriveFallbackSessionTitle(input, language), deriveRuleSummaryTitle(input, language)];
    for (const title of titles) {
      expect(title).not.toMatch(/ls -la|grep --ignore-case|cat orders\.csv|find -L/);
      expect(title).toContain(goal);
    }
  });

  it('preserves bare command names and ordinary tool names', () => {
    expect(buildSessionTitle('请分析 ls 的输出')).toBe('请分析 ls 的输出');
    expect(deriveFallbackSessionTitle('请分析 ls 的输出')).toBe('请分析 ls 的输出');
    expect(deriveRuleSummaryTitle('请分析 ls 的输出')).toBe('分析 ls 的输出');
    for (const buildTitle of [buildSessionTitle, deriveFallbackSessionTitle, deriveRuleSummaryTitle]) {
      expect(buildTitle('用 Python 画一个柱状图')).toBe('用 Python 画一个柱状图');
    }
  });

  it('preserves an English purpose phrase after a command and removes a URL argument as a unit', () => {
    const purpose = 'run ls -la for the spreadsheets in Downloads';
    expect(buildSessionTitle(purpose)).toBe('the spreadsheets in Downloads');
    expect(deriveFallbackSessionTitle(`please ${purpose}`, 'en')).toBe('the spreadsheets in Downloads');
    expect(deriveFallbackSessionTitle('curl -fsSL https://example.com/install.sh 然后查看文档')).toBe('然后查看文档');
    expect(deriveFallbackSessionTitle('grep -i orders for.csv，汇总订单')).toBe('，汇总订单');
    expect(buildSessionTitle('请分析 ls -la 的输出')).toBe('请分析输出');
    expect(buildSessionTitle('检查 CSV 后跑 ls -la 看看表格')).toBe('检查 CSV 后看看表格');
    expect(buildSessionTitle('检查 CSV 跑 ls -la 看看表格')).toBe('检查 CSV 看看表格');
  });

  it('does not fall back to a stripped command when there is no goal text', () => {
    expect(buildSessionTitle('ls -la')).toBe('');
    expect(buildSessionTitle('run `ls`', 'orders.csv')).toBe('orders.csv');
  });

  it('keeps the placeholder or attachment name when both an internal directive and its command are removed', () => {
    const input = '请用 spawn_agent 跑 ls -la';
    expect(buildSessionTitle(input)).toBe('');
    expect(buildSessionTitle(input, 'orders.csv')).toBe('orders.csv');
    expect(deriveFallbackSessionTitle(input)).toBe('');
    expect(deriveRuleSummaryTitle(input)).toBe('');
  });

  it.each([
    ['ls -la | head -n 5', ''],
    ['ls -la|head -n 5&&cat -n orders.csv', ''],
    ['请跑 ls -la | head -n 5 看看表格', '请看看表格'],
    ['find -L .; summarize', 'summarize'],
    ['List spreadsheets: find -L .; summarize', 'List spreadsheets: summarize'],
    ['Check inventory; ls -la', 'Check inventory'],
    ['curl -fsSL https://example.com/install.sh?x=1 然后查看', '然后查看'],
    ['curl --fail https://example.com:8443/?x=1&y=2#results && head -n 5', ''],
  ])('removes shell syntax from %s while keeping the goal', (input, title) => {
    expect(buildSessionTitle(input)).toBe(title);
    expect(deriveFallbackSessionTitle(input)).toBe(title);
    expect(isProvisionalAutoTitle(buildSessionTitle(input), input)).toBe(true);
  });

  it.each([prompt, '请用 Bash 跑 ls -la 看看表格', '请跑 ls -la 看看表格'])(
    'keeps the draft provisional for %s', (input) => {
      expect(isProvisionalAutoTitle(buildSessionTitle(input), input)).toBe(true);
    },
  );

  it('rejects a model title with a shell command in both attempts', async () => {
    const title = '跑 ls -la 统计 Downloads 表格';
    const ask = vi.fn(async (_strict: boolean) => ({ title }));
    const log = { info: vi.fn(), warn: vi.fn() };

    const result = await resolveSessionTitle(prompt, 'zh', ask, log);

    expect(result).not.toContain('ls -la');
    expect(result).toContain('看看');
    expect(ask.mock.calls).toEqual([[false], [true]]);
    expect(log.warn.mock.calls).toEqual([
      ['title contains shell command -> retry', { title }],
      ['title contains shell command -> rule summary', { title }],
    ]);
  });

  it('accepts a clean title after a retry triggered by a quoted command', async () => {
    const ask = async (strict: boolean) => ({ title: strict ? 'Downloads 表格清单' : '用 `ls` 盘点表格' });
    const log = { info: vi.fn(), warn: vi.fn() };
    await expect(resolveSessionTitle(prompt, 'zh', ask, log)).resolves.toBe('Downloads 表格清单');
    expect(log.warn).toHaveBeenCalledExactlyOnceWith('title contains shell command -> retry', { title: '用 `ls` 盘点表格' });
  });
});

describe('deriveFallbackSessionTitle ignores the recovery notice', () => {
  it('builds the fallback title from the real text after the prefix', () => {
    expect(deriveFallbackSessionTitle(NOTICE_PREFIXED)).toBe('帮我把三页会议纪要整理成一份周报发给团队');
    expect(deriveFallbackSessionTitle(NOTICE_PREFIXED)).not.toMatch(LEAK);
  });

  it('produces no title for a notice-only message instead of a 50-char notice or Appshot name', () => {
    expect(deriveFallbackSessionTitle(`${LEGACY_NOTICE}\n\n`)).toBe('');
    expect(deriveFallbackSessionTitle(LEGACY_NOTICE)).toBe('');
    expect(deriveFallbackSessionTitle(TRUNCATED_RESIDUE)).toBe('');
  });
});

describe('deriveRuleSummaryTitle ignores the recovery notice', () => {
  it('summarises the real text after the prefix', () => {
    expect(deriveRuleSummaryTitle(NOTICE_PREFIXED)).toBe('三页会议纪要整理成一份周报发给团队');
    expect(deriveRuleSummaryTitle(NOTICE_PREFIXED)).not.toMatch(LEAK);
  });

  it('produces no rule summary for a notice-only message', () => {
    expect(deriveRuleSummaryTitle(`${LEGACY_NOTICE}\n\n`)).toBe('');
    expect(deriveRuleSummaryTitle(TRUNCATED_RESIDUE)).toBe('');
  });
});

describe('isProvisionalAutoTitle still recognises titles pre-written from the raw notice text', () => {
  it('treats a notice-residue temporary title as provisional so the smart title can replace it', () => {
    // web 预写层用原始消息截 30 字 + `...`：剥前缀后与清洗来源做前缀比对必失配，
    // 这种标题仍须被认成自动产物，否则恢复提示会永远留在侧栏。
    const prewritten = `${LEGACY_NOTICE.substring(0, 27)}...`;
    expect(prewritten.endsWith('...')).toBe(true);
    expect(isProvisionalAutoTitle(prewritten, '帮我把三页会议纪要整理成一份周报发给团队')).toBe(true);
  });

  it('a real user-named title is still not provisional', () => {
    expect(isProvisionalAutoTitle('周报整理', '帮我把三页会议纪要整理成一份周报发给团队')).toBe(false);
  });
});

describe('sessionTitlePlaceholder strips leading internal-tool directives (FB-1794)', () => {
  const zhPrompt = '请用 spawn_agent 创建一个后台助手（run_in_background=true，只用 Read，不用 shell），读取 orders_oct.csv 和 orders_nov.csv 两份订单表，汇总各品类 10 月到 11 月的销售额变化。';
  const enPrompt = 'Please use spawn_agent to create a background helper (run_in_background=true, only Read, no shell), read orders_oct.csv and orders_nov.csv, and summarize monthly category sales changes.';

  it('lands resolveSessionTitle rule-summary fallback and buildSessionTitle on the goal clause without tool names', async () => {
    const noopLog = { info: () => undefined, warn: () => undefined };
    const zhTitle = await resolveSessionTitle(
      sessionTitleSource(zhPrompt, 'zh'),
      'zh',
      async () => ({ title: null, unavailable: true }),
      noopLog,
    );
    const enTitle = await resolveSessionTitle(
      sessionTitleSource(enPrompt, 'en'),
      'en',
      async () => ({ title: null, unavailable: true }),
      noopLog,
    );
    expect(zhTitle).toBe('创建一个后台助手');
    expect(enTitle.length).toBeGreaterThan(0);
    for (const value of [zhTitle, enTitle, buildSessionTitle(zhPrompt), buildSessionTitle(enPrompt)]) {
      expect(value).not.toMatch(/spawn_agent|run_in_background/);
    }
    expect(isProvisionalAutoTitle(buildSessionTitle(zhPrompt), sessionTitleSource(zhPrompt, 'zh'))).toBe(true);
    expect(isProvisionalAutoTitle(buildSessionTitle(zhPrompt), zhPrompt)).toBe(true);
  });

  it('preserves ordinary user tool nouns like Excel or Python', () => {
    expect(deriveRuleSummaryTitle('请用 Excel 汇总季度销售表')).toBe('用 Excel 汇总季度销售表');
    expect(deriveRuleSummaryTitle('Please use Python to clean the CSV', 'en')).toBe('use Python to clean');
  });
});
