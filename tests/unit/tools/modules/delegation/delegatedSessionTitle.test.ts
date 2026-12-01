import { describe, expect, it } from 'vitest';

import { deriveDelegatedSessionTitle } from '../../../../../src/host/tools/modules/delegation/delegatedSessionTitle';

const cp = (value: string) => [...value].length;

// N-FIX-DELEGATE-SESSION-…-TITLE ①：六类输入都给出 ≤20 code points 的短主题；
// 截断的一律以单个 `…`（U+2026）收尾，绝不出现 `...`（`...` 会被
// isProvisionalAutoTitle 当临时档，智能标题会回头改写）。
describe('deriveDelegatedSessionTitle', () => {
  it('60 字符英文句子（无中途句读）截到 19 位 + …，共 20 个 code points', () => {
    const task = 'Turn our weekly meeting notes into three points in an email.';
    expect(cp(task)).toBe(60);
    const title = deriveDelegatedSessionTitle(task);
    expect(cp(title)).toBe(20);
    expect(title).toBe('Turn our weekly mee…');
    expect(title.endsWith('…')).toBe(true);
    expect(title.endsWith('...')).toBe(false);
  });

  it('中文句子：逗号处截断，短于上限不加省略号', () => {
    const title = deriveDelegatedSessionTitle('请把本周会议纪要整理成三个要点，再写一段简短的总结，方便我贴进邮件里发出去。');
    expect(title).toBe('请把本周会议纪要整理成三个要点');
    expect(cp(title)).toBeLessThanOrEqual(20);
    expect(title.endsWith('...')).toBe(false);
  });

  it('无中途句读的 60 字中文句子截断为 20 个 code points', () => {
    const task = '请把我们这周会上讨论过的所有事情都整理成一份既能贴进邮件又能让人一眼看懂的总结并列出三个要点以及下一步行动计划和负责人。';
    expect(cp(task)).toBe(60);
    const title = deriveDelegatedSessionTitle(task);
    expect(cp(title)).toBe(20);
    expect(title.endsWith('…')).toBe(true);
    expect(title.endsWith('...')).toBe(false);
  });

  it('多行文本取第一个非空行', () => {
    const title = deriveDelegatedSessionTitle('\n \nTurn the notes in notes.txt into three key points, then a short summary\nsecond line detail');
    expect(cp(title)).toBe(20);
    expect(title.startsWith('Turn the notes in n')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
    expect(title.endsWith('...')).toBe(false);
  });

  it('行首 “- ” 列表标记被剥掉再截断', () => {
    const title = deriveDelegatedSessionTitle('- Turn the meeting notes in notes.txt into three key points and a short summary I can paste into an email');
    expect(cp(title)).toBe(20);
    expect(title.startsWith('- ')).toBe(false);
    expect(title.startsWith('Turn the meeting no')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
    expect(title.endsWith('...')).toBe(false);
  });

  it('行首编号标记 “1. ” 被剥掉，逗号前截断', () => {
    const title = deriveDelegatedSessionTitle('1. 整理会议纪要，写成三个要点');
    expect(title).toBe('整理会议纪要');
  });

  it('emoji：25 个火箭 emoji 截到 19 个 + …，按 code points 计数不劈开代理对', () => {
    const title = deriveDelegatedSessionTitle('🚀'.repeat(25));
    expect(cp(title)).toBe(20);
    expect(title).toBe(`${'🚀'.repeat(19)}…`);
    expect(title.endsWith('...')).toBe(false);
  });

  it('emoji 落在截断边界上不被劈成半个代理对', () => {
    const title = deriveDelegatedSessionTitle('一二三四五六七八九十一二三四五六七八🚀九十');
    expect(cp(title)).toBe(20);
    expect(title.endsWith('…')).toBe(true);
    expect(title.endsWith('🚀…')).toBe(true);
    expect(title.endsWith('...')).toBe(false);
  });

  it('中文 + emoji 混排：逗号前截断', () => {
    const title = deriveDelegatedSessionTitle('整理纪要🚀发给团队，越快越好');
    expect(title).toBe('整理纪要🚀发给团队');
  });

  it('两端引号被剥掉（直弯、中西式）', () => {
    expect(deriveDelegatedSessionTitle('"Turn the notes into three key points and a summary email for me"')).toMatch(/^Turn the notes into/);
    const title = deriveDelegatedSessionTitle('「整理会议纪要成三个要点，写总结」');
    expect(title).toBe('整理会议纪要成三个要点');
  });

  it('空文本与纯空白降级为 Delegated session', () => {
    expect(deriveDelegatedSessionTitle('')).toBe('Delegated session');
    expect(deriveDelegatedSessionTitle('  \n \t\n  ')).toBe('Delegated session');
    expect(deriveDelegatedSessionTitle(null)).toBe('Delegated session');
    expect(deriveDelegatedSessionTitle(undefined)).toBe('Delegated session');
  });

  it('恰好 20 个 code points 原样保留，21 个才截断', () => {
    const exactly20 = '一二三四五六七八九十一二三四五六七八九十';
    expect(cp(exactly20)).toBe(20);
    expect(deriveDelegatedSessionTitle(exactly20)).toBe(exactly20);
    const truncated = deriveDelegatedSessionTitle(`${exactly20}一`);
    expect(cp(truncated)).toBe(20);
    expect(truncated.endsWith('…')).toBe(true);
    expect(truncated.endsWith('...')).toBe(false);
  });

  it('真实工单示例：截断来自 20 个 code points 上限，不是 notes.txt 的句点', () => {
    const title = deriveDelegatedSessionTitle('Open a new chat and have it turn the meeting notes in notes.txt into three key points and a short summary I can paste into an email');
    expect(cp(title)).toBe(20);
    expect(title).toBe('Open a new chat and…');
    expect(title.endsWith('...')).toBe(false);
  });

  it('文件名里的点不断句，weekly.md 与 weekly.csv 各自保留扩展名', () => {
    expect(deriveDelegatedSessionTitle('新建 weekly.md')).toBe('新建 weekly.md');
    expect(deriveDelegatedSessionTitle('新建 weekly.csv')).toBe('新建 weekly.csv');
    expect(cp('新建 detailed-weekly.md')).toBe(21);
    expect(deriveDelegatedSessionTitle('新建 detailed-weekly.md')).toBe('新建 detailed-weekly.md');
    const csv = deriveDelegatedSessionTitle('新建 detailed-weekly.csv');
    expect(csv).toBe('新建 detailed-weekly.csv');
    expect(csv).not.toBe('新建 detailed-weekly.md');
    expect(deriveDelegatedSessionTitle('v1.2 发布说明')).toBe('v1.2 发布说明');
  });

  it('句点后有空白才断句；全角句号、问号、叹号、分号仍断', () => {
    expect(deriveDelegatedSessionTitle('整理报告. 然后发送')).toBe('整理报告');
    expect(deriveDelegatedSessionTitle('整理报告。然后发送')).toBe('整理报告');
    expect(deriveDelegatedSessionTitle('完成了吗? 继续')).toBe('完成了吗');
    expect(deriveDelegatedSessionTitle('太好了! 发送')).toBe('太好了');
    expect(deriveDelegatedSessionTitle('a；b')).toBe('a');
  });

  it('超过 24 个 code points 且以 .md 结尾仍截到 19 位 + 一个 …', () => {
    const task = `${'a'.repeat(27)}.md`;
    expect(cp(task)).toBe(30);
    const title = deriveDelegatedSessionTitle(task);
    expect(cp(title)).toBe(20);
    expect(title).toBe(`${'a'.repeat(19)}…`);
    expect(title.endsWith('…')).toBe(true);
    expect(title.endsWith('...')).toBe(false);
  });
});

describe('deriveDelegatedSessionTitle UI locale', () => {
  it.each(['Delete', 'remove', 'erase', 'rm'])('zh: localizes an English single-file %s task', (verb) => {
    expect(deriveDelegatedSessionTitle(`${verb} "草稿2.tmp" from the Desktop folder.`, 'zh')).toBe('删除 草稿2.tmp');
  });

  it('zh: uses the generic title for other English tasks', () => {
    expect(deriveDelegatedSessionTitle('Summarize 草稿2.tmp for the team.', 'zh')).toBe('后台任务');
    expect(deriveDelegatedSessionTitle('Delete 草稿2.tmp and 草稿3.tmp.', 'zh')).toBe('后台任务');
    expect(deriveDelegatedSessionTitle('Read delete.tmp.', 'zh')).toBe('后台任务');
  });

  it('zh: uses the generic title for empty text', () => {
    expect(deriveDelegatedSessionTitle('   ', 'zh')).toBe('后台任务');
  });

  it('zh: preserves truncation for Chinese text outside the file name', () => {
    const task = '请把本周会议纪要整理成三个要点，再写一段简短的总结。';
    expect(deriveDelegatedSessionTitle(task, 'zh')).toBe('请把本周会议纪要整理成三个要点');
  });

  it('zh: keeps the extension within the 24-code-point title limit', () => {
    expect(deriveDelegatedSessionTitle(`Delete ${'拟'.repeat(17)}.tmp.`, 'zh')).toBe(`删除 ${'拟'.repeat(17)}.tmp`);
    expect(deriveDelegatedSessionTitle(`Delete ${'拟'.repeat(18)}.tmp.`, 'zh')).toBe(`删除 ${'拟'.repeat(16)}…`);
  });

  it('en: retains the English title and fallback', () => {
    expect(deriveDelegatedSessionTitle('Turn our weekly meeting notes into three key points.', 'en')).toBe('Turn our weekly mee…');
    expect(deriveDelegatedSessionTitle('', 'en')).toBe('Delegated session');
  });
});

describe('Chinese delegated titles with absolute file paths', () => {
  it.each(['/var/tmp/workspace/草稿2.tmp', String.raw`C:\Temp\workspace\草稿2.tmp`])(
    'shows the basename for %s after a colon without whitespace',
    (path) => {
      const task = `请删除工作区里的这个文件：${path}（文件名 草稿2.tmp，位于工作区根目录，已确认存在）。只需删除这一个文件。`;
      const title = deriveDelegatedSessionTitle(task, 'zh');
      expect(title).toBe('请删除工作区里的这个文件：草稿2.tmp');
      expect(title).not.toMatch(/[\\/]/);
    },
  );
});

it('keeps the Chinese delete target when a qualifier pushes the absolute path past the first clause', () => {
  const task = '请删除工作区里的这个文件（用户已明确要求删除，走删除确认卡片即可）：绝对路径 /var/tmp/workspace/草稿2.tmp 。删除后确认该文件已不存在。';
  expect(deriveDelegatedSessionTitle(task, 'zh')).toBe('删除 草稿2.tmp');
});

describe('compact and direct Chinese UI titles', () => {
  it('keeps compact Chinese text and handles a delete verb glued to a colon', () => {
    expect(deriveDelegatedSessionTitle('看报告.pdf', 'zh')).toBe('看报告.pdf');
    expect(deriveDelegatedSessionTitle('请删除：/var/tmp/草稿2.tmp', 'zh')).toBe('请删除：草稿2.tmp');
    expect(deriveDelegatedSessionTitle('Delete:草稿2.tmp', 'zh')).toBe('删除 草稿2.tmp');
  });

  it('uses the delete title when the file is the direct object', () => {
    expect(deriveDelegatedSessionTitle('Please delete the file named 草稿2.tmp.', 'zh')).toBe('删除 草稿2.tmp');
    expect(deriveDelegatedSessionTitle('rm -v 草稿2.tmp', 'zh')).toBe('删除 草稿2.tmp');
    expect(deriveDelegatedSessionTitle('Remove the ambiguity in design.md.', 'zh')).toBe('后台任务');
    expect(deriveDelegatedSessionTitle('Do not delete design.md.', 'zh')).toBe('后台任务');
  });
});

describe('Chinese titles only summarize an explicit single-file delete', () => {
  it.each([
    ['negated delete', '请不要删除工作区里非常重要的最终审核文件：/var/tmp/important.pdf', 'important.pdf'],
    ['write instructions', '请把清除缓存的说明详尽地写进新的工作区文件：/var/tmp/guide.md', 'guide.md'],
    ['edit text', '请移除简介里的错别字。修改 /var/tmp/readme.md', 'readme.md'],
    ['additional path in parentheses', '请删除工作区里的这个文件：绝对路径 /var/tmp/archive-a.tmp（以及 /var/tmp/b.tmp）', 'archive-a.tmp'],
    ['additional relative file', '请删除工作区里的这个文件：绝对路径 /var/tmp/archive-a.tmp 和 b.tmp', 'archive-a.tmp'],
    ['negated follow-up', '请删除工作区里的这个文件：绝对路径 /var/tmp/archive-a.tmp。请不要删除该文件。', 'archive-a.tmp'],
    ['additional path on the next line', '请删除工作区里的这个文件：绝对路径 /var/tmp/archive-a.tmp\n以及 /var/tmp/b.tmp', 'archive-a.tmp'],
  ])('retains the task wording for %s', (_case, task, name) => {
    const title = deriveDelegatedSessionTitle(task, 'zh');
    expect(title).not.toBe(`删除 ${name}`);
    expect(title).toMatch(/^请/u);
    expect(title).not.toContain('/var/tmp/');
  });
});

it('keeps the file identifiable in the original confirmed Chinese delete task', () => {
  const task = '请删除工作区里的一个文件：绝对路径 /var/tmp/草稿2.tmp（相对工作区路径为 草稿2.tmp）。用户已明确要求删除该文件。删除后请确认文件已不存在，并报告结果。只删这一个文件，不要动其他内容。';
  expect(deriveDelegatedSessionTitle(task, 'zh')).toBe('删除 草稿2.tmp');
});

describe('Chinese UI titles with paths joined by a conjunction', () => {
  it('keeps both files when Chinese text joins paths without spaces', () => {
    expect(deriveDelegatedSessionTitle('整理 /tmp/周报.md和/tmp/附录.md', 'zh')).toBe('整理 周报.md和附录.md');
  });

  it('uses the generic title for an English delete with multiple joined paths', () => {
    expect(deriveDelegatedSessionTitle('Delete /tmp/a.tmp和/tmp/b.tmp', 'zh')).toBe('后台任务');
  });
});
