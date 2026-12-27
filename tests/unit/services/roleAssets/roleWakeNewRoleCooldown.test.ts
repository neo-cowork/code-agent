// Dismissed new-role suggestions, exercised through the real proposal store.
// The tables cover classes of wording rather than single phrases: words that are
// both an action and an object, weak words that are all a draft has, verbs the
// host does not know, and longer drafts as models write them.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRoleWakeProposalsPath } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import {
  dismissWakeProposal,
  listWakeProposals,
  storeWakeProposalsFromWake,
} from '../../../../src/host/services/roleAssets/roleWakeFindWork';

const SOURCE = 'Researcher';
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
type Draft = readonly [title: string, name: string, responsibilities: string, initialRoutine: string];

const suggestion = ([title, name, responsibilities, initialRoutine]: Draft) =>
  ({ kind: 'create_role', title, draft: { name, responsibilities, initialRoutine } });
const suggest = (draft: Draft, roleId = SOURCE) => storeWakeProposalsFromWake({
  roleId, finalOutput: '```wake_proposals\n' + JSON.stringify([suggestion(draft)]) + '\n```',
});

async function suggestAndDismiss(draft: Draft): Promise<void> {
  expect(await suggest(draft)).toBe(1);
  expect(await dismissWakeProposal(SOURCE, draft[0])).toEqual({ success: true });
}

describe('new-role suggestions after a dismissal', () => {
  const previousDataDir = process.env.CODE_AGENT_DATA_DIR;
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-cooldown-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });
  afterEach(async () => {
    vi.useRealTimers();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const audit: Draft = ['Annual audit', 'Audit tracker', 'Track the audit', 'Review the audit weekly'];
  const hours: Draft = ['Timesheets', 'Timekeeper', 'Track hours', 'Review hours weekly'];

  // The same draft under another title and name. Every object here is a word
  // that is an instruction, a job label or a time unit somewhere else.
  it.each<[string, Draft, string, string]>([
    ['an action as the object', audit, 'Audit progress', 'Compliance coordinator'],
    ['a time unit as the object', hours, 'Overtime', 'Payroll helper'],
    ['a job label as the object', ['Agents', 'Shift lead', 'Track agents', 'Review agents weekly'], 'Support staffing', 'Rota planner'],
    ['a weekday abbreviation as the object', ['SAT prep', 'Tutor', 'Track SAT', 'Review SAT weekly'], 'Exam prep', 'Coach'],
    ['a single letter as the object', ['R upkeep', 'Maintainer', 'Track R', 'Review R weekly'], 'Statistics upkeep', 'Package keeper'],
    ['a Chinese action as the object', ['审核进度', '审核专员', '跟踪审核', '每周复核审核'], '合规跟进', '合规协调员'],
    ['a single Chinese character as the object', ['账目', '记账员', '核对账', '每周核对账'], '财务', '出纳'],
  ])('blocks an unchanged draft with %s until the exact deadline', async (_case, original, title, name) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const expiry = Date.now() + COOLDOWN_MS;
    await suggestAndDismiss(original);
    const repeat: Draft = [title, name, original[2], original[3]];
    vi.setSystemTime(expiry - 1);
    expect(await suggest(repeat)).toBe(0);
    expect(await listWakeProposals(SOURCE)).toEqual([]);
    vi.setSystemTime(expiry);
    expect(await suggest(repeat)).toBe(1);
    expect(await listWakeProposals(SOURCE)).toMatchObject([suggestion(repeat)]);
  });

  it.each<[string, Draft, Draft]>([
    ['a plural object', audit, ['Compliance watch', 'Compliance lead', 'Monitor audits', 'Check audits every Friday']],
    ['an object used as a modifier', audit, ['Compliance watch', 'Compliance lead', 'Monitor audit progress', 'Check audit progress weekly']],
    ['joined instructions', audit, ['Compliance watch', 'Compliance lead', 'Track and review the audit', 'Check and verify the audit on Mondays']],
    ['a time unit as the object', hours, ['Overtime', 'Payroll helper', 'Monitor hours', 'Check hours every Monday']],
    ['a Chinese action as the object', ['审核进度', '审核专员', '跟踪审核', '每周复核审核'], ['合规跟进', '合规协调员', '核对审核', '周五检查审核']],
    ['a Chinese noun phrase', ['票据', '票据员', '发票核对', '每周发票复核'], ['账务', '账务员', '发票检查', '每周发票审核']],
    ['verbs outside the known instructions', ['Invoices', 'Payables clerk', 'Reconcile invoices', 'Summarize invoices weekly'], ['Billing', 'Billing lead', 'Examine invoices', 'Validate invoices every Friday']],
    ['a longer cadence', ['Invoices', 'Payables clerk', 'Track invoices', 'Review invoices every two weeks'], ['Billing', 'Billing lead', 'Monitor invoices', 'Check invoices at the end of each month']],
    ['a longer Chinese cadence', ['核账', '票据员', '核对发票', '每两周核对一次发票'], ['账务', '账务员', '检查发票', '每月底检查发票']],
    ['work named only by the heading', ['Invoice review', 'Invoice auditor', 'Review', 'Check weekly'], ['Billing', 'Billing lead', 'Track invoices', 'Check invoices weekly']],
  ])('blocks a rewrite with %s in both directions', async (_case, first, second) => {
    await suggestAndDismiss(first);
    expect(await suggest(second)).toBe(0);
    await fs.rm(getRoleWakeProposalsPath(SOURCE));
    await suggestAndDismiss(second);
    expect(await suggest(first)).toBe(0);
    expect(await listWakeProposals(SOURCE)).toEqual([]);
  });

  it.each<[string, Draft, Draft]>([
    ['instructions that name no work', ['Invoice review', 'Invoice auditor', 'Review', 'Check weekly'], ['Weekly billing check', 'Billing reviewer', 'Review', 'Check weekly']],
    ['a shared follow-up routine', ['Invoice review', 'Invoice auditor', 'Track invoices', 'Follow up weekly'], ['Hiring', 'Recruiter', 'Track candidates', 'Follow up weekly']],
    ['a shared weekday routine', ['Invoice review', 'Invoice auditor', 'Track invoices', 'Review Friday mornings'], ['Hiring', 'Recruiter', 'Track candidates', 'Review Friday mornings']],
    ['progress on another object', ['Annual audit', 'Audit tracker', 'Track audit progress', 'Review audit progress weekly'], ['Hiring', 'Recruiter', 'Track hiring progress', 'Review hiring progress weekly']],
    ['another kind of vendor work', ['Vendor audits', 'Compliance lead', 'Track vendor audits', 'Review vendor audits weekly'], ['Vendor invoices', 'Payables lead', 'Track vendor invoices', 'Review vendor invoices weekly']],
    ['another kind of approval', ['Invoice approvals', 'Invoice approver', 'Invoice approvals', 'Check invoice approvals weekly'], ['Expense approvals', 'Expense approver', 'Expense approvals', 'Check expense approvals weekly']],
    ['another job on the same Chinese channel', ['社媒运营', '社媒编辑', '策划社媒帖子并回复评论', '每周四起草下周的社媒帖子'], ['社媒投放', '投放专员', '核对社媒广告预算和消耗', '每周一汇总社媒广告花费']],
    ['the same report about another document', ['Vendor invoices', 'Payables lead', 'Track vendor invoices', 'Draft an invoice summary weekly'], ['Vendor contracts', 'Contracts lead', 'Track vendor contracts', 'Draft a contract summary weekly']],
    ['the same Chinese report about another document', ['供应商发票', '应付专员', '跟踪供应商发票', '每周起草发票摘要'], ['供应商合同', '合同专员', '跟踪供应商合同', '每周起草合同摘要']],
    ['a second instruction about another document', ['供应商发票', '应付专员', '整理供应商发票并撰写摘要', '每周起草发票摘要'], ['供应商合同', '合同专员', '整理供应商合同并撰写摘要', '每周起草合同摘要']],
    ['the same two instructions for another customer matter', ['客户合同', '合同专员', '整理客户合同并撰写摘要', '每周更新合同摘要'], ['客户投诉', '客服专员', '整理客户投诉并撰写摘要', '每周更新投诉摘要']],
    ['another Chinese specialty', ['审核进度', '审核专员', '跟踪审核', '每周复核审核'], ['招聘', '招聘专员', '跟踪简历', '每周复核简历']],
  ])('allows %s in both directions', async (_case, first, second) => {
    await suggestAndDismiss(first);
    expect(await suggest(second)).toBe(1);
    await fs.rm(getRoleWakeProposalsPath(SOURCE));
    await suggestAndDismiss(second);
    expect(await suggest(first)).toBe(1);
    expect(await listWakeProposals(SOURCE)).toMatchObject([suggestion(first)]);
  });

  // Each entry is one job as two different wakes would word it.
  const jobs: ReadonlyArray<readonly [Draft, Draft]> = [
    [
      ['Create an expense reconciler', 'Expense Reconciler', 'Match interview receipts to expense claims and flag missing or duplicate records', 'Every Friday, compare new claims with receipts and draft a discrepancy list'],
      ['Weekly claims check', 'Claims Clerk', 'Compare expense claims against interview receipts and report duplicates', 'On Friday afternoons, review receipts and claims and list each discrepancy'],
    ],
    [
      ['Hiring coordinator', 'Recruiting Coordinator', 'Schedule interviews and keep candidate notes current', 'Each Monday, list candidates waiting for an interview slot'],
      ['Interview desk', 'Talent Partner', 'Arrange candidate interviews and update candidate notes', 'Weekly, chase candidates who still need an interview'],
    ],
    [
      ['Someone for support tickets', 'Support Lead', 'Sort incoming support tickets and spot repeated complaints', 'Summarize unresolved support tickets every morning'],
      ['Ticket triage', 'Helpdesk Owner', 'Triage support tickets and group repeated complaints', 'Daily, list unresolved tickets'],
    ],
    [
      ['设立报销核对专员', '报销核对专员', '核对访谈发票与报销清单，标出金额不符和缺票的记录', '每周五核对新增发票和报销单，列出差异清单'],
      ['访谈费用对账', '费用对账员', '比对报销清单和访谈发票，找出缺票与重复记录', '周五下午整理报销差异清单'],
    ],
    [
      ['合同续签', '合同管理员', '关注合同到期日期，准备续签条款', '每月初列出六十天内到期的合同'],
      ['到期合同提醒', '法务助理', '跟踪合同到期情况和续签条款', '每月底检查即将到期的合同'],
    ],
    // The segmenter splits words it does not know into single characters: 社媒, 舆情, 竞品.
    [
      ['社媒运营', '社媒编辑', '策划社媒帖子并回复评论', '每周四起草下周的社媒帖子'],
      ['帖子排期', '内容编辑', '撰写社媒帖子，跟进帖子评论', '每周准备一批社媒帖子'],
    ],
    [
      ['舆情跟进', '舆情专员', '收集竞品舆情并标出负面报道', '每天早上汇总舆情简报'],
      ['媒体监测', '公关助理', '整理负面报道和竞品动态', '每日更新舆情摘要'],
    ],
    [
      ['短视频剪辑', '视频剪辑师', '剪辑短视频并撰写视频标题', '每周剪辑三条短视频'],
      ['视频制作', '内容制作', '制作短视频，撰写标题与封面文案', '每周交付一批短视频'],
    ],
    // 并 starts another instruction, so 撰写 is an action and not something to work on.
    [
      ['论文速读', '文献助理', '检索新论文并撰写摘要', '每周挑选五篇论文写摘要'],
      ['文献综述', '研究助理', '整理新论文，提炼论文摘要和结论', '每周一更新论文摘要列表'],
    ],
  ];
  it.each(jobs.map(([original, rewrite], index) => ({ job: original[0], original, rewrite, index })))(
    'recognizes $job reworded and still allows every other job', async ({ original, rewrite, index }) => {
      await suggestAndDismiss(original);
      expect(await suggest(rewrite)).toBe(0);
      const dismissal = await fs.readFile(getRoleWakeProposalsPath(SOURCE), 'utf8');
      for (const other of jobs.filter((_, position) => position !== index).flat()) {
        await fs.writeFile(getRoleWakeProposalsPath(SOURCE), dismissal);
        expect(await suggest(other), other[0]).toBe(1);
      }
    },
  );

  it('keeps the dismissed draft for comparison, only for its source role', async () => {
    await suggestAndDismiss(audit);
    const stored = JSON.parse(await fs.readFile(getRoleWakeProposalsPath(SOURCE), 'utf8')) as unknown;
    expect(stored).toMatchObject({ proposals: [], dismissed: [{ title: audit[0], draft: suggestion(audit).draft }] });
    const repeat: Draft = ['Audit progress', 'Compliance coordinator', audit[2], audit[3]];
    expect(await suggest(repeat)).toBe(0);
    expect(await suggest(repeat, 'Analyst')).toBe(1);
  });
});
