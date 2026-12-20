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
  rewriteSessionTitlePaths,
  sessionTitleSource,
  shouldKeepLocalTitleOverCloud,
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

describe('sessionTitlePlaceholder rewrites absolute paths in fallback and draft titles', () => {
  it('rewrites a single path to its basename across rule summary, fallback, and draft titles (zh & en)', () => {
    const zhMsg = '帮我分析 /Users/example/work/q3/report.pdf 的数据';
    const zhRule = deriveRuleSummaryTitle(zhMsg, 'zh', { avoidFragment: true });
    expect(zhRule).toBe('分析 report.pdf 的数据');
    expect(zhRule).toContain('report.pdf');
    expect(zhRule).not.toContain('/');
    expect(deriveFallbackSessionTitle(zhMsg, 'zh')).toBe('帮我分析 report.pdf 的数据');
    expect(buildSessionTitle(zhMsg)).toBe('帮我分析 report.pdf 的数据');

    expect(deriveRuleSummaryTitle('整理 /Users/example/work/q3/ 里的材料', 'zh', { avoidFragment: true }))
      .toBe('整理 q3 里的材料');
    expect(deriveFallbackSessionTitle('查看 ~/Desktop/summary.xlsx 的图表', 'zh'))
      .toBe('查看 summary.xlsx 的图表');
    expect(deriveFallbackSessionTitle('Read /home/example/docs/notes.md carefully', 'en'))
      .toBe('Read notes.md carefully');
    expect(buildSessionTitle('Inspect C:\\Users\\example\\finance\\budget.xlsx before Friday'))
      .toBe('Inspect budget.xlsx before Fri...');
    expect(deriveRuleSummaryTitle('Please analyze C:/Users/example/finance/budget.xlsx revenue', 'en', { avoidFragment: true }))
      .toBe('analyze budget.xlsx');
  });

  it('collapses two or more paths into a localized count phrase and drops joiners between them', () => {
    const zhTwo = '比较 /Users/example/a/x.pdf 和 ~/Desktop/y.xlsx';
    expect(deriveRuleSummaryTitle(zhTwo, 'zh', { avoidFragment: true })).toBe('比较 2 个文件');
    expect(deriveFallbackSessionTitle(zhTwo, 'zh')).toBe('比较 2 个文件');
    expect(buildSessionTitle(zhTwo)).toBe('比较 2 个文件');
    expect(buildSessionTitle('对比/Users/example/dir1和C:\\Users\\example\\dir2')).toBe('对比2 个文件');
    expect(buildSessionTitle('对比/Users/example/dir1和/Users/example/dir2')).toBe('对比2 个文件');
    expect(buildSessionTitle('对比/Users/example/dir1和~/Desktop/y.xlsx')).toBe('对比2 个文件');

    const zhThree = '汇总 /Users/example/a/x.pdf、~/Desktop/y.xlsx 与 /home/example/c/z.docx 的结论';
    expect(deriveRuleSummaryTitle(zhThree, 'zh', { avoidFragment: true })).toBe('汇总 3 个文件 的结论');
    expect(deriveFallbackSessionTitle(zhThree, 'zh')).toBe('汇总 3 个文件 的结论');
    expect(buildSessionTitle(zhThree)).toBe('汇总 3 个文件 的结论');

    const enTwo = 'Compare /Users/example/a/x.pdf and C:\\Users\\example\\y.docx';
    expect(deriveRuleSummaryTitle(enTwo, 'en', { avoidFragment: true })).toBe('Compare 2 files');
    expect(deriveFallbackSessionTitle(enTwo, 'en')).toBe('Compare 2 files');
    expect(deriveRuleSummaryTitle(enTwo, 'zh')).toBe('Compare 2 files');
    expect(deriveFallbackSessionTitle(enTwo, 'zh')).toBe('Compare 2 files');
    expect(buildSessionTitle(enTwo)).toBe('Compare 2 files');

    const enThree = 'Merge /Users/example/a.csv, C:/Users/example/b.csv, and ~/Downloads/c.csv';
    expect(deriveRuleSummaryTitle(enThree, 'en', { avoidFragment: true })).toBe('Merge 3 files');
    expect(buildSessionTitle(enThree)).toBe('Merge 3 files');

    for (const value of [
      deriveRuleSummaryTitle(zhTwo, 'zh', { avoidFragment: true }),
      deriveFallbackSessionTitle(zhTwo, 'zh'),
      buildSessionTitle(zhTwo),
      deriveRuleSummaryTitle(enTwo, 'en', { avoidFragment: true }),
      deriveFallbackSessionTitle(enTwo, 'en'),
      buildSessionTitle(enTwo),
    ]) {
      expect(value).not.toMatch(/\/Users\/|\/home\/|~\/|C:\\|C:\//i);
    }
  });

  it('keeps path-rewritten temporary titles provisional so smart titles can still replace them', () => {
    const cases = [
      '帮我分析 /Users/example/work/q3/report.pdf 的数据',
      '请帮我仔细核对季度营收明细表 /Users/example/work/q3/quarterly-revenue-report-2026.pdf 里的同比波动原因并给出总结',
      '比较 /Users/example/a/x.pdf 和 ~/Desktop/y.xlsx',
      'Compare /Users/example/a/x.pdf and C:\\Users\\example\\y.docx',
    ];
    for (const msg of cases) {
      const draft = buildSessionTitle(msg);
      expect(draft).not.toMatch(/\/Users\/|~\/|C:\\/);
      expect(isProvisionalAutoTitle(draft, msg)).toBe(true);
      expect(isProvisionalAutoTitle(draft, sessionTitleSource(msg, 'zh'))).toBe(true);
      expect(isProvisionalAutoTitle(deriveFallbackSessionTitle(msg, 'zh'), msg)).toBe(true);
      expect(isProvisionalAutoTitle('Q3 报告核心发现', msg)).toBe(false);
    }
  });
});

describe('sessionTitlePlaceholder rewrites /Volumes and spaced bare paths', () => {
  const PATH_LEAK_RE = /\/Volumes\/|\/Users\/|TeamDrive|Team Drive|Demo Person|Demo and family|family account|research and development|dogfood|PrivatePlans|Private Plans|Quarterly Plans|Documents|Research and Development|Plan then Review Notes|Finance|Accounts to be reviewed/;

  function expectNoPathLeak(title: string): void {
    expect(title).not.toMatch(PATH_LEAK_RE);
  }

  it.each([
    '/Volumes/TeamDrive/PrivatePlans/meeting-agenda.txt',
    '/Users/Demo Person/Documents/meeting-agenda.txt',
    '/Users/Demo and family account/Documents/meeting-agenda.txt',
    '/Users/Demo and family/Documents/meeting-agenda.txt',
    '/Volumes/Team Drive/Research and development/meeting-agenda.txt',
    '/Users/dogfood/Quarterly Plans/meeting-agenda.txt',
    '/Volumes/Team Drive/Private Plans/meeting-agenda.txt',
    '/Volumes/Team Drive/Research and Development/meeting-agenda.txt',
    '/Volumes/Team Drive/Plan then Review Notes/meeting-agenda.txt',
    '/Volumes/Research and Development/Private Plans/meeting-agenda.txt',
    '/Volumes/Finance please Archive/Review then Publish/meeting-agenda.txt',
    '/Volumes/Finance/Accounts to be reviewed/meeting-agenda.txt',
  ])('rewrites the whole bare path in %s to only its basename across title entries', (input) => {
    const titles = [
      rewriteSessionTitlePaths(input),
      buildSessionTitle(input),
      deriveFallbackSessionTitle(input),
      deriveRuleSummaryTitle(input),
    ];
    for (const title of titles) {
      expect(title).toBe('meeting-agenda.txt');
      expectNoPathLeak(title);
    }
  });

  it('keeps single spaces inside a final basename only when the spaced tokens end in a file extension', () => {
    const input = '/Users/Demo Person/Documents/meeting agenda.txt';
    for (const title of [
      rewriteSessionTitlePaths(input),
      buildSessionTitle(input),
      deriveFallbackSessionTitle(input),
      deriveRuleSummaryTitle(input),
    ]) {
      expect(title).toBe('meeting agenda.txt');
      expectNoPathLeak(title);
    }
  });

  it('does not treat a bare path root followed by prose as a path span', () => {
    expect(rewriteSessionTitlePaths('Open /Users/ backup')).toBe('Open /Users/ backup');
    expect(rewriteSessionTitlePaths('Open /Volumes/ backup')).toBe('Open /Volumes/ backup');
    expect(rewriteSessionTitlePaths('Read /Users/example/a.pdf and /home/ notes')).toBe('Read a.pdf and /home/ notes');
  });

  it('treats extension-like directory segments followed by a slash as directories', () => {
    expect(rewriteSessionTitlePaths('Open /Volumes/Budget v2.0/Q3.pdf')).toBe('Open Q3.pdf');
    expect(rewriteSessionTitlePaths('Compare /Volumes/Budget v2.0/Q3.pdf /Users/example/a.pdf')).toBe('Compare 2 files');
  });

  it('rewrites quoted /Volumes paths with spaces to their basename', () => {
    const input = 'Open "/Volumes/Team Drive/Private Plans/meeting-agenda.txt" carefully';
    expect(rewriteSessionTitlePaths(input)).toBe('Open meeting-agenda.txt carefully');
    expectNoPathLeak(rewriteSessionTitlePaths(input));
  });

  it('preserves trailing Chinese prose after /Volumes and spaced-directory paths', () => {
    const cases = [
      ['帮我分析 /Volumes/TeamDrive/PrivatePlans/meeting-agenda.txt 的数据', '帮我分析 meeting-agenda.txt 的数据'],
      ['请核对 /Users/dogfood/Quarterly Plans/meeting-agenda.txt 的数据', '请核对 meeting-agenda.txt 的数据'],
      ['请核对 /Volumes/Team Drive/Private Plans/meeting-agenda.txt 的数据', '请核对 meeting-agenda.txt 的数据'],
    ] as const;
    for (const [input, expected] of cases) {
      expect(rewriteSessionTitlePaths(input)).toBe(expected);
      expect(buildSessionTitle(input)).toBe(expected);
      expect(deriveFallbackSessionTitle(input, 'zh')).toBe(expected);
      for (const title of [rewriteSessionTitlePaths(input), buildSessionTitle(input), deriveFallbackSessionTitle(input, 'zh'), deriveRuleSummaryTitle(input, 'zh')]) {
        expectNoPathLeak(title);
      }
    }
  });

  it('preserves trailing English prose instead of swallowing it into the path', () => {
    const cases = [
      ['Read /Users/Demo Person/Documents/meeting-agenda.txt carefully', 'Read meeting-agenda.txt carefully'],
      ['Review /Volumes/Team Drive/Private Plans/meeting-agenda.txt carefully', 'Review meeting-agenda.txt carefully'],
      ['Check /Users/Demo Person/Documents/meeting-agenda.txt please review', 'Check meeting-agenda.txt please review'],
    ] as const;
    for (const [input, expected] of cases) {
      expect(rewriteSessionTitlePaths(input)).toBe(expected);
      expect(deriveFallbackSessionTitle(input, 'en')).toBe(expected);
      for (const title of [rewriteSessionTitlePaths(input), buildSessionTitle(input), deriveFallbackSessionTitle(input, 'en'), deriveRuleSummaryTitle(input, 'en')]) {
        expectNoPathLeak(title);
      }
    }
  });

  // Owner decision 2026-12-18: everything between the root and the range's last separator is
  // hidden; losing a clause there is accepted.
  it.each([
    ['Open /Users/example/project and summarize docs/notes.md', 'Open notes.md', 'Open notes.md'],
    ['Open /Users/example/project and inspect docs/notes.md', 'Open notes.md', 'Open notes.md'],
    ['Open /Users/example/project and edit src/main.ts', 'Open main.ts', 'Open main.ts'],
    ['Open /Users/example/project AND edit src/main.ts', 'Open main.ts', 'Open main.ts'],
    ['Open /Users/example/project then edit src/main.ts', 'Open main.ts', 'Open main.ts'],
    ['Check /Users/example/project then edit src/main.ts', 'Check main.ts', 'Check main.ts'],
    ['Compare /Users/example/notes please see report.pdf and /Users/other/b.pdf', 'Compare 2 files', 'Compare 2 files'],
    ['Open /Volumes/Team Drive/project and edit src/main.ts', 'Open main.ts', 'Open main.ts'],
  ])('hides the clause before the last separator after the bare root in %s', (input, expected, summary) => {
    expect.soft(rewriteSessionTitlePaths(input)).toBe(expected);
    expect.soft(buildSessionTitle(input)).toBe(expected.length > 30 ? expected.slice(0, 30) + '...' : expected);
    expect.soft(deriveFallbackSessionTitle(input, 'en')).toBe(expected);
    expect.soft(deriveRuleSummaryTitle(input, 'en')).toBe(summary);
  });

  it.each([
    ['Compare /Volumes/Team Drive/Private Plans/a.pdf /Users/Demo Person/Documents/b.pdf', 'Compare 2 files'],
    ['Compare /Volumes/Team Drive/Private Plans/a.pdf and /Users/Demo Person/Documents/b.pdf', 'Compare 2 files'],
    ['比较 /Volumes/Team Drive/Private Plans/a.pdf和/Users/Demo Person/Documents/b.pdf', '比较 2 个文件'],
    ['汇总 /Volumes/Team Drive/Private Plans/a.pdf与/Users/Demo Person/Documents/b.pdf', '汇总 2 个文件'],
  ])('collapses whitespace/and-separated or CJK-glued paths in %s', (input, expected) => {
    const titles = [
      rewriteSessionTitlePaths(input),
      buildSessionTitle(input),
      deriveFallbackSessionTitle(input),
      deriveRuleSummaryTitle(input),
    ];
    for (const title of titles) {
      expect(title).toBe(expected);
      expectNoPathLeak(title);
    }
    expect(isProvisionalAutoTitle(buildSessionTitle(input), input)).toBe(true);
  });

  it.each([
    // Path only: every spaced folder word stays inside the path.
    ['/Volumes/TeamDrive/PrivatePlans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/Demo Person/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/dogfood/Quarterly Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/Team Drive/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/Research and Development/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/Finance/Accounts to be reviewed/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/Team Drive/Plan then Review Notes/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/Team Drive/Research and Development/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/Finance please Archive/Review then Publish/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/R AND D/Plan Then Review Notes/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/Demo Person/Documents/meeting agenda.txt', 'meeting agenda.txt'],
    ['/Users/Demo and family/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/Demo and family account/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['Read /home/demo and family account/Documents/meeting agenda.txt carefully', 'Read meeting agenda.txt carefully'],
    ['查看 /Volumes/Team and friends archive/meeting agenda.txt的数据', '查看 meeting agenda.txt的数据'],
    ['Compare /Users/example/project and docs/notes.md', 'Compare notes.md'],
    ['Compare /Users/Demo and family account/project and docs/notes.md', 'Compare notes.md'],
    ['Compare /Volumes/Team Drive/project and docs/notes.md', 'Compare notes.md'],
    ['Read /home/demo and family/Documents/meeting agenda.txt carefully', 'Read meeting agenda.txt carefully'],
    ['查看 /Volumes/Team and friends/meeting agenda.txt的数据', '查看 meeting agenda.txt的数据'],
    ['Compare /Users/example/notes without modifying /Users/other/b.pdf', 'Compare 2 files'],
    ['Compare /Volumes/Team Drive/notes after checking ~/other/b.pdf', 'Compare 2 files'],
    ['Compare /Users/example/meeting agenda.txt without changing /Volumes/Team Drive/b.pdf', 'Compare 2 files without changing'],
    // English prose: a clause before the range's last separator is hidden (accepted loss).
    ['Open /Users/example/project and edit src/main.ts', 'Open main.ts'],
    ['Open /Users/example/project AND edit src/main.ts', 'Open main.ts'],
    ['Open /Users/example/project then edit src/main.ts', 'Open main.ts'],
    ['Open /Users/example/project and summarize docs/notes.md', 'Open notes.md'],
    ['Open /Users/example/project and inspect docs/notes.md', 'Open notes.md'],
    ['Check /Users/example/project then edit src/main.ts', 'Check main.ts'],
    ['Open /Volumes/Team Drive/project and edit src/main.ts', 'Open main.ts'],
    ['Compare /Users/example/notes please see report.pdf and /Users/other/b.pdf', 'Compare 2 files'],
    ['Read /Users/Demo Person/Documents/meeting-agenda.txt carefully', 'Read meeting-agenda.txt carefully'],
    ['Review /Volumes/Team Drive/Private Plans/meeting-agenda.txt carefully', 'Review meeting-agenda.txt carefully'],
    ['Check /Users/Demo Person/Documents/meeting-agenda.txt please review', 'Check meeting-agenda.txt please review'],
    ['Open "/Volumes/Team Drive/Private Plans/meeting-agenda.txt" carefully', 'Open meeting-agenda.txt carefully'],
    // The clause before the range's last separator is hidden, whatever its words are.
    ['Check /Users/example/project to explain docs/architecture.md', 'Check architecture.md'],
    // Chinese prose: particles after a file name are kept; a clause before the last separator is hidden.
    ['帮我分析 /Volumes/TeamDrive/PrivatePlans/meeting-agenda.txt 的数据', '帮我分析 meeting-agenda.txt 的数据'],
    ['请核对 /Users/dogfood/Quarterly Plans/meeting-agenda.txt 的数据', '请核对 meeting-agenda.txt 的数据'],
    ['请核对 /Volumes/Team Drive/Private Plans/meeting-agenda.txt 的数据', '请核对 meeting-agenda.txt 的数据'],
    ['打开 /Users/example/project 并编辑 src/main.ts', '打开 main.ts'],
    ['打开 /Users/example/project 然后编辑 src/main.ts', '打开 main.ts'],
    ['打开 /Users/example/project 再看 docs/notes.md', '打开 notes.md'],
    ['打开 /Users/example/project并编辑 src/main.ts', '打开 main.ts'],
    // Two or more paths collapse to a count phrase.
    ['Compare /Volumes/Team Drive/Private Plans/a.pdf /Users/Demo Person/Documents/b.pdf', 'Compare 2 files'],
    ['Compare /Volumes/Team Drive/Private Plans/a.pdf and /Users/Demo Person/Documents/b.pdf', 'Compare 2 files'],
    ['比较 /Volumes/Team Drive/Private Plans/a.pdf和/Users/Demo Person/Documents/b.pdf', '比较 2 个文件'],
    ['汇总 /Volumes/Team Drive/Private Plans/a.pdf与/Users/Demo Person/Documents/b.pdf', '汇总 2 个文件'],
    ['Compare /Volumes/Team Drive without modifying /Users/other/b.pdf', 'Compare 2 files'],
    ['Compare /Volumes/Team Drive /Users/example/b.pdf', 'Compare 2 files'],
    ['Compare /Volumes/Budget v2.0/Q3.pdf /Users/example/a.pdf', 'Compare 2 files'],
    // Bare roots and extension-like folder names.
    ['Open /Users/ backup', 'Open /Users/ backup'],
    ['Open /Volumes/ backup', 'Open /Volumes/ backup'],
    ['Read /Users/example/a.pdf and /home/ notes', 'Read a.pdf and /home/ notes'],
    ['Open /Volumes/Budget v2.0/Q3.pdf', 'Open Q3.pdf'],
  ])('pins the display title of %s as %s', (input, expected) => {
    const draft = buildSessionTitle(input);
    expect(rewriteSessionTitlePaths(input)).toBe(expected);
    expect(deriveFallbackSessionTitle(input)).toBe(expected);
    expect(draft).toBe(expected.length > 30 ? `${expected.slice(0, 30)}...` : expected);
    expect(isProvisionalAutoTitle(draft, input)).toBe(true);
  });
});

// Owner decision 2026-12-18 (acceptance ①): a bare path's range runs from its root marker to the
// next root marker or the end of the title; nothing before the range's last separator is shown,
// and the file name ends with the first word that has a file extension.
describe('sessionTitlePlaceholder hides everything before the last separator of a bare path range', () => {
  const LEAK_RE = /\/Volumes|\/Users|\/home|Team ?Drive|Demo|family|account|dogfood|Private ?Plans|Quarterly Plans|Documents|research and development|example|project|docs\//i;

  it.each([
    ['/Volumes/Team Drive/research and development/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/Demo and family account/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/Demo Person/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/dogfood/Quarterly Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/TeamDrive/PrivatePlans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/Demo Person/Documents/meeting-agenda.txt 里的第三条', 'meeting-agenda.txt 里的第三条'],
    ['/Users/a/b.txt 改成 v2.0 版本', 'b.txt 改成 v2.0 版本'],
    ['Compare /Users/example/project and docs/notes.md', 'Compare notes.md'],
    ['Merge /Users/Demo and family account/Documents/meeting-agenda.txt into /Volumes/Team Drive/research and development/minutes.txt', 'Merge 2 files into'],
    ['把 /Users/Demo Person/Documents/meeting-agenda.txt 合并进 /Volumes/Team Drive/research and development/minutes.txt', '把 2 个文件 合并进'],
    ['/Users/Demo and family account/Documents/meeting-agenda.txt 和 /Volumes/Team Drive/research and development/minutes.txt', '2 个文件'],
    ['/Users/dogfood/Quarterly Plans/meeting-agenda.txt和/Volumes/Team Drive/Private Plans/minutes.txt', '2 个文件'],
    // A date after the file name cannot pull the last separator back into the account or volume.
    ['/Users/Demo and family account/Documents/meeting-agenda.txt 在 12/18 前完成', 'meeting-agenda.txt 在 12/18 前完成'],
    ['/Volumes/Team Drive/research and development/meeting-agenda.txt 在 12/18 前完成', 'meeting-agenda.txt 在 12/18 前完成'],
  ])('shows %s as %s', (input, expected) => {
    const draft = buildSessionTitle(input);
    for (const title of [rewriteSessionTitlePaths(input), deriveFallbackSessionTitle(input)]) {
      expect(title).toBe(expected);
      expect(title).not.toMatch(LEAK_RE);
    }
    expect(draft).toBe(expected.length > 30 ? `${expected.slice(0, 30)}...` : expected);
    expect(draft).not.toMatch(LEAK_RE);
    expect(deriveRuleSummaryTitle(input)).not.toMatch(LEAK_RE);
    expect(isProvisionalAutoTitle(draft, input)).toBe(true);
  });

  it('keeps a range without a file name after its last separator as a directory path', () => {
    expect(rewriteSessionTitlePaths('整理 /Users/example/work/q3/ 里的材料')).toBe('整理 q3 里的材料');
    expect(rewriteSessionTitlePaths('/Users/a/b.txt 在 12/18 前完成')).toBe('b.txt 在 12/18 前完成');
  });

  it.each([
    ['/Volumes/[Team Drive]/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Volumes/(Backup) Team Drive/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['Open /Users/[Demo Person]/(Final) report.pdf carefully', 'Open (Final) report.pdf carefully'],
    ['核对 /home/(Demo Person)/[Final] report.pdf 的数据', '核对 [Final] report.pdf 的数据'],
    ['~/[Team Drive]/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    [String.raw`C:\(Backup) Team Drive\Private Plans\meeting-agenda.txt`, 'meeting-agenda.txt'],
    ['Compare /Volumes/[Team Drive]/a.txt and /Users/(Demo Person)/b.pdf', 'Compare 2 files'],
  ])('recognizes punctuation immediately after a path root in %s', (input, expected) => {
    const title = rewriteSessionTitlePaths(input);
    expect(title).toBe(expected);
    expect(title).not.toMatch(/Volumes|Backup|Team Drive|Private Plans|Demo Person/);
  });

  // Owner decision 2026-12-20: a space right after the root is as ambiguous as any other space,
  // so the whole range is a path and only its file name is shown.
  it.each([
    ['/Volumes/ Team Drive/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/Users/ Demo Person/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['/home/ Demo Person/Documents/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['~/ Team Drive/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    [String.raw`C:\ Team Drive\Private Plans\meeting-agenda.txt`, 'meeting-agenda.txt'],
    ['/Volumes/ Team and friends archive/Private Plans/meeting-agenda.txt', 'meeting-agenda.txt'],
    ['Open /Volumes/ Team Drive/Private Plans/meeting-agenda.txt 里的第三条', 'Open meeting-agenda.txt 里的第三条'],
    ['打开 /Volumes/ Team Drive/Private Plans/meeting-agenda.txt 里的第三条', '打开 meeting-agenda.txt 里的第三条'],
    ['Open /Volumes/ Team Drive/Private Plans/meeting-agenda.txt and check item three', 'Open meeting-agenda.txt and check item three'],
    ['Compare /Volumes/ Team Drive/a.txt and /Users/ Demo Person/b.pdf', 'Compare 2 files'],
    ['比较 /Volumes/ Team Drive/a.txt和/Users/ Demo Person/b.pdf', '比较 2 个文件'],
    // Accepted loss, as with `Compare /Users/example/project and docs/notes.md`.
    ['Open /Users/ backup and docs/notes.md', 'Open notes.md'],
    // A leaf without an extension is hidden the same way.
    ['/Volumes/ Team Drive/Private Plans/README', 'README'],
    ['/Users/ Demo Person/Documents/README', 'README'],
    ['打开 /Users/ Demo Person/Documents/README 里的说明', '打开 README 里的说明'],
    ['Open /Volumes/ Team Drive/Private Plans/README carefully', 'Open README carefully'],
    // A leaf that opens with a bracket is the name, not a cue to fall back to its parent.
    ['/Volumes/ Team Drive/[README]', '[README]'],
    ['/Users/ Demo Person/Documents/[README]', '[README]'],
    ['打开 /Users/ Demo Person/Documents/[README] 里的说明', '打开 [README] 里的说明'],
  ])('hides a space after the root in %s', (input, expected) => {
    const draft = buildSessionTitle(input);
    for (const title of [rewriteSessionTitlePaths(input), deriveFallbackSessionTitle(input)]) {
      expect(title).toBe(expected);
      expect(title).not.toMatch(/Volumes|Users|home|Team|Drive|Private Plans|Demo Person|Documents|friends|backup|docs|[\\/]/);
    }
    expect(draft).toBe(expected.length > 30 ? `${expected.slice(0, 30)}...` : expected);
    expect(deriveRuleSummaryTitle(input)).not.toMatch(/Volumes|Users|home|Team Drive|Private Plans|Demo Person|Documents|friends/);
    expect(isProvisionalAutoTitle(draft, input)).toBe(true);
  });

  it.each([
    'Open /Volumes/ backup',
    'Open /Users/ backup',
    '打开 /Volumes/ 备份盘',
    'Open /Volumes/ backup by 12/18',
    '打开 /Volumes/ 备份盘 在 12/18 前完成',
  ])('keeps a root followed by a space and no later separator verbatim in %s', (input) => {
    expect(rewriteSessionTitlePaths(input)).toBe(input);
  });

  it.each([
    ['/Volumes/Backup v2.0/[Final] meeting-agenda.txt', '[Final] meeting-agenda.txt'],
    ['/Users/john.doe/(Final) report.pdf', '(Final) report.pdf'],
    [String.raw`Open C:\Users\john.doe\(Final) report.pdf carefully`, 'Open (Final) report.pdf carefully'],
    ['Compare /Volumes/Backup v2.0/[Final] a.txt and /Users/john.doe/(Final) b.pdf', 'Compare 2 files'],
  ])('keeps punctuation at the start of the filename in %s', (input, expected) => {
    const title = rewriteSessionTitlePaths(input);
    expect(title).toBe(expected);
    expect(title).not.toMatch(/Backup|Volumes|john\.doe/);
  });

  it.each([
    ['/Volumes/Team Drive/[README]', '[README]'],
    ['/Volumes/[Team Drive]/[README]', '[README]'],
    ['Open /Users/Demo Person/Documents/(Final) notes carefully', 'Open (Final) notes carefully'],
    [String.raw`C:\Team Drive\【README】`, '【README】'],
  ])('keeps an extensionless leaf that opens with a bracket in %s', (input, expected) => {
    for (const title of [rewriteSessionTitlePaths(input), deriveFallbackSessionTitle(input)]) {
      expect(title).toBe(expected);
      expect(title).not.toMatch(/Volumes|Users|Team Drive|Demo Person|Documents|[\\/]/);
    }
  });

  it.each([
    ['/Volumes/Budget v2.0/Private Plans/README', 'README'],
    ['/Volumes/Backup 2024.01/photos/img_1234', 'img_1234'],
    ['整理 /Users/john.doe/Projects 里的仓库', '整理 Projects 里的仓库'],
    ['Open /Users/example/a.txt/README carefully', 'Open README carefully'],
  ])('hides dotted parents of an extensionless leaf in %s', (input, expected) => {
    for (const title of [rewriteSessionTitlePaths(input), deriveFallbackSessionTitle(input), buildSessionTitle(input)]) {
      expect(title).toBe(expected);
      expect(title).not.toMatch(/Budget|Private Plans|Backup|photos|john\.doe|example|a\.txt|[\\/]/i);
    }
  });

  it.each([
    ['/Users/Demo and family account/Documents', 'Documents'],
    ['/Volumes/Team Drive/research and development/Documents', 'Documents'],
    ['整理 /Users/Demo and family account/Documents/ 里的材料', '整理 Documents 里的材料'],
  ])('hides everything before the last separator of directory %s', (input, expected) => {
    for (const title of [rewriteSessionTitlePaths(input), deriveFallbackSessionTitle(input), buildSessionTitle(input)]) {
      expect(title).toBe(expected);
      // Documents is the expected leaf here. Any second occurrence would still be a leak.
      expect(title.replace('Documents', '')).not.toMatch(LEAK_RE);
    }
  });

  it('still treats drafts stored under the rule before 2026-12-18 as automatic', () => {
    const source = 'Open /Users/example/p and src/a.ts';
    const storedDraft = 'Open p and src/a.ts';
    expect(buildSessionTitle(source)).toBe('Open a.ts');
    expect(isProvisionalAutoTitle(storedDraft, source)).toBe(true);
    expect(isProvisionalAutoTitle('Open project and summarize doc...', 'Open /Users/example/project and summarize docs/notes.md')).toBe(true);
    expect(shouldKeepLocalTitleOverCloud('周会议程整理', storedDraft, source)).toBe(true);
    expect(isProvisionalAutoTitle('周会议程整理', source)).toBe(false);
  });

  it('still treats a draft stored under the rule before 2026-12-18 as automatic when a later root opens with a bracket', () => {
    // That rule never matched a root followed by punctuation, so the second path stayed in the draft.
    const source = 'Read /Users/a/x /Users/(b)/y';
    expect(buildSessionTitle(source)).toBe('Read 2 files');
    expect(isProvisionalAutoTitle('Read x /Users/(b)/y', source)).toBe(true);
    expect(isProvisionalAutoTitle('周会议程整理', source)).toBe(false);
  });

  it('ends the range at a line break, which a bare path cannot contain', () => {
    const prompt = 'Read /Users/Demo Person/Documents/meeting-agenda.txt\nthen write docs/summary.md';
    expect(rewriteSessionTitlePaths(prompt)).toBe('Read meeting-agenda.txt\nthen write docs/summary.md');
    expect(deriveFallbackSessionTitle(prompt)).toBe('Read meeting-agenda.txt');
    expect(buildSessionTitle(prompt)).not.toMatch(/Demo|Documents|\/Users/);
  });
});
