// A background task without a list of outputs may have been asked a question only. When its report fails, nothing is
// missing then: 季度销售.xlsx里哪个区域卖得最好. A file or a change that was asked for and not made is.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import type { RequestedOutputs } from '../../../src/host/task/requestedOutputSlots';
import { SUMMARY_FILE, askInBackground, deliver, expectDelivered, expectFailed, finish, letHostFinalizeReports, saveEarlier, setUpTaskReports, visibleReplies, workspace } from './deliveredTaskReportHarness';

const SALES = '季度销售.xlsx';
const LAST_YEAR = '去年销售.xlsx';
const reports = ['no_output', 'model_error'] as const;

/** No list and no other file named: nothing says that a file was to be saved, except the user's own words. */
const QUESTIONS = [
  `帮我算一下${SALES}里各区域的总额，在后台做`, `总结${SALES}`, `${SALES}里哪个区域卖得最好`, `Look at ${SALES} and tell me which region sold best.`, `瞅瞅${SALES}，告诉我哪个区域卖得最好`,
  `瞅瞅 ${SALES}，告诉我哪个区域卖得最好`, `扒一扒${SALES}，哪个区域最差`, `照着${SALES}讲讲趋势`,
  `唠唠${SALES}里的华东`, `${SALES}和${LAST_YEAR}差在哪`, `数据都保存在${SALES}里，哪个区域最好`, `这是刚导出的${SALES}，哪个区域最差`, `我昨天更新了${SALES}，说说哪个区域最好`, `${SALES}最近改了哪些地方`,
  `${SALES}里加拿大的总额是多少`, `因为这个表格太长，挑重点讲讲${SALES}`, `琢磨琢磨${SALES}，不要写脚本文件，也不要删除任何文件`, `瞅瞅${SALES}，不要生成新表.xlsx`, `瞅瞅${SALES}，不要生成新表.csv，直接说结论`,
  `Which product sold best in ${SALES}?`, `How did sales change by region in ${SALES}?`, `Total the sales per store in ${SALES}.`, `Explain ${SALES} without changing it.`,
  `Look into ${SALES} and tell me the average order and store count.`, `给张总讲讲${SALES}`, `弄不懂${SALES}里的第三列，讲讲`, `把收入最高的区域从${SALES}里挑出来念给我`,
  `${SALES}里哪些客户都流失了`, `${SALES}里全年目标完成了几成`, `帮我复盘一下${SALES}，总结成三点`, `List all columns in ${SALES} and what they mean.`, `${SALES}里哪些行需要修改`, `${SALES}里的公式要怎么改`,
];
const NOTHING_DONE = [
  `给${SALES}加一行合计`, `把${SALES}按金额排序`, `${SALES}按区域汇总，导出一份表格`, `把合计输入${SALES}`, `汇总到华东${SALES}`, `瞅瞅${SALES}，出一份华东${SALES}`,
  `瞅瞅${SALES}，出一份表格`, `瞅瞅${SALES}，汇总成华东${SALES}`, `${SALES}删掉空行再告诉我哪个区域最高`, `把${LAST_YEAR}的数据挪到${SALES}`, `按区域汇总${SALES} → ${LAST_YEAR}`, `按区域汇总${SALES}，结果放${LAST_YEAR}`,
  `要更新的文件：${SALES}`, `能不能给${SALES}加一行合计，看看哪个区域最高`, `瞅瞅${SALES}，重新做一份`, `瞅瞅${SALES}，出汇总.csv`, `不要改动${SALES}另存为新表.xlsx`, `瞅瞅data/${SALES}，哪个区域最好`,
  `Look at ${SALES} and add a total row.`, `Total ${LAST_YEAR} by region into ${SALES}.`, `Look at ${SALES}, I want a new spreadsheet with the totals.`, `Read ${LAST_YEAR} and sort ${SALES}.`, `${SALES}的错别字改掉`,
  `${SALES}的字体统一成宋体`, `${SALES}里重复的行合并掉`, `${SALES}里华东的行挪到最前面`, `Hide the cost column in ${SALES}.`, `给${SALES}加一列说明哪个区域最高`,
];

/** A new file that the user gives no name. The task names it in its list, or at least records it. */
const NEW_FILE_WITHOUT_NAME = [
  `把${SALES}整理一下，按区域出一份汇总表，在后台做，做完告诉我`, `瞅瞅${SALES}，按区域弄一份表给我`, `${SALES}按区域汇总，做成一张新表`, `${SALES}太乱了，帮我按区域理一份干净的表格出来`, `对着${SALES}给我列一份各区域总额的表`,
  `${SALES}按区域汇总一下，结果存成新文件，在后台做`, `Take ${SALES} and give me a new spreadsheet with totals per region.`, `Summarize ${SALES} by region and save the result as a new file.`,
];
/** The file itself is to change. A copy next to it is no replacement. */
const CHANGES_TO_FILE = [
  `给${SALES}加一行合计`, `更新${SALES}里华东的数字`, `修改${SALES}，把表头改成中文`, `把${SALES}的空行删掉`, `Update ${SALES} with the new prices.`, `Edit ${SALES} so that the header is bold.`,
];

setUpTaskReports();

beforeEach(async () => {
  letHostFinalizeReports();
  await saveEarlier(SALES);
  await saveEarlier(LAST_YEAR);
});

describe('no list, and the request names only files that were there before', () => {
  const readOnly: RequestedOutputs[] = [{ outputs: [], inputs: [SALES], readOnly: true }];

  it.each(QUESTIONS.flatMap((request) => [{ request, listing: 'no list', contracts: [] }, { request, listing: 'read-only', contracts: readOnly }])
    .flatMap((row) => reports.map((report) => ({ ...row, report }))))('an answer is enough: $request ($listing, $report)', async ({ request, contracts, report }) => {
    const [task] = await askInBackground(request, 1, contracts);
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it('an answer is enough, whatever the task saved on the way', async () => {
    const [task] = await askInBackground(`扒一扒${SALES}，哪个区域最差`);
    await writeFile(join(workspace, 'notes.xlsx'), 'notes');
    await deliver(task, join(workspace, 'notes.xlsx'));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each(NOTHING_DONE.flatMap((request) => reports.map((report) => ({ request, report }))))('a file or a change was asked for: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request);
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies()).toHaveLength(1);
    expect(visibleReplies()[0]).toContain('.xlsx · 未核实');
  });

  it('the new file was saved, but not in its folder', async () => {
    const [task] = await askInBackground(`${SALES} by region: ${SUMMARY_FILE} belongs in reports/.`);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it.each([`Total the product sales in ${SALES} and save the result as ${SUMMARY_FILE}.`, `Total the sales per store in ${SALES} and save them as ${SUMMARY_FILE}.`])('the workbook is only the material: %s', async (request) => {
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', 'no_output');
    expectDelivered(task);
  });
});

describe('the task saved a file that has no name in the request', () => {
  const file = '季度销售_区域汇总.xlsx';
  const lists: Record<string, RequestedOutputs[]> = { listed: [{ outputs: [{ format: 'xlsx', file }], inputs: [] }], 'format only': [{ outputs: [{ format: 'xlsx' }], inputs: [] }], recorded: [] };
  const each = (requests: readonly string[], listings: readonly string[]) => requests.flatMap((request) => listings.flatMap((listing) => reports.map((report) => ({ request, listing, report }))));

  it.each([...each(QUESTIONS, ['listed', 'format only']), ...each(NEW_FILE_WITHOUT_NAME, Object.keys(lists))])('nothing is missing: $request ($listing, $report)', async ({ request, listing, report }) => {
    const [task] = await askInBackground(request, 1, lists[listing]);
    await deliver(task, join(workspace, file));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each(each([...QUESTIONS, ...NEW_FILE_WITHOUT_NAME], ['listed']))('it is not there: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request, 1, lists.listed);
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies().join()).toContain(`${file} · 未核实`);
  });

  it.each(each(CHANGES_TO_FILE, Object.keys(lists)))('the change was not made: $request ($listing, $report)', async ({ request, listing, report }) => {
    const [task] = await askInBackground(request, 1, lists[listing]);
    await deliver(task, join(workspace, file));
    await finish(task, 'completed', report);
    expectFailed(task);
    // With a list, the lines name only the files in it.
    if (listing === 'recorded') expect(visibleReplies().join()).toContain(`${SALES} · 未核实`);
  });
});

/** The parser knows no .csv or .md, so such a file has to be found in the request by its own rule. */
describe('a second file in another format', () => {
  const contracts = [{ listing: 'no list', contract: [] }, { listing: 'the list has only the workbook', contract: [{ outputs: [{ format: 'xlsx', file: 'report.xlsx' }], inputs: [SALES] }] }] as Array<{ listing: string; contract: RequestedOutputs[] }>;
  const both = [
    ['Save report.xlsx and report.csv.', 'report.csv'], ['Save the totals as totals.csv and report.xlsx.', 'totals.csv'], [`按区域汇总${SALES}，生成report.xlsx和明细.csv`, '明细.csv'],
    [`按区域汇总${SALES}，出一份report.xlsx，再导出一份明细.csv，做完告诉我`, '明细.csv'], [`按区域汇总${SALES}，另存为 report.xlsx、说明.md`, '说明.md'],
  ].flatMap(([request, second]) => contracts.flatMap((row) => reports.map((report) => ({ request, second, report, ...row }))));

  it.each(both)('only the workbook is saved: $request ($listing, $report)', async ({ request, contract, report }) => {
    const [task] = await askInBackground(request, 1, contract);
    await deliver(task, join(workspace, 'report.xlsx'));
    await finish(task, 'completed', report);
    expectFailed(task);
  });

  it.each(both)('both are saved: $request ($listing, $report)', async ({ request, second, contract, report }) => {
    const [task] = await askInBackground(request, 1, contract);
    await deliver(task, join(workspace, 'report.xlsx'));
    await deliver(task, join(workspace, second));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each([
    '读取old.csv，生成report.xlsx', 'Read old.csv and save report.xlsx.', '读取missing.csv，生成report.xlsx', '生成report.xlsx，不要生成report.csv', 'Save report.xlsx, do not create report.csv.', 'Save report.xlsx or report.csv.',
    '存成report.xlsx或者report.csv都行', 'Save report.xlsx with the data from https://example.com/a.csv.', '用Node.js做一份report.xlsx', '生成report.xlsx，格式参考模板.json',
  ])('the other file is not to be saved: %s', async (request) => {
    await saveEarlier('old.csv');
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, 'report.xlsx'));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });
});
