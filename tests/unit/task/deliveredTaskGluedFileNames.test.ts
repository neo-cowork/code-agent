// Chinese requests need no space in front of a file name. 读取季度销售.xlsx names the workbook, not a file 读取季度销售.xlsx
// that the task failed to deliver.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { runDeliverableDiskCheckGate } from '../../../src/host/agent/runtime/deliverableDiskCheck';
import { separateFileNames } from '../../../src/host/agent/runtime/gluedFileNames';
import { reconcileFinalOutputs } from '../../../src/host/agent/runtime/requestedOutputs';
import type { RequestedOutputs } from '../../../src/host/task/requestedOutputSlots';
import {
  SUMMARY_FILE, add, askInBackground, deliver, expectDelivered, expectFailed, finish, letHostFinalizeReports, messages, saveEarlier, setUpTaskReports, stored, visibleReplies, workspace,
} from './deliveredTaskReportHarness';

const SALES = '季度销售.xlsx';
const LAST_YEAR = '去年销售.xlsx';
const IN_FOLDER = `reports/${SUMMARY_FILE}`;
/** Requests that ask to change the workbook itself. */
const IN_PLACE = [
  `把${SALES}加一行合计。`, `更新${SALES}，加一行合计。`, `修改${SALES}，加一行合计。`, `在${SALES}里加一行合计`, `给${SALES}加一列占比`, `编辑${SALES}的表头，改成中文`,
  `把合计写进${SALES}`, `把合计输入${SALES}`, `读取${SALES}，加一行合计，直接覆盖${SALES}`, `把${LAST_YEAR}的数据加到${SALES}`, `汇总 ${SALES}，在最后加一行合计。`,
];
/** No list, and no wording asks to save or change the workbook, which was there before. Another file is to be saved. */
const MATERIAL = [
  `${SALES}按区域汇总，另存为${SUMMARY_FILE}`, `${SALES} 按区域汇总销售额，结果存为 ${SUMMARY_FILE}，做完告诉我`, `帮我做个汇总：${SALES}，按区域，另存为${SUMMARY_FILE}`,
  `${SALES}这个表按区域汇总一下，生成${SUMMARY_FILE}`, `${SALES} needs totals by region, save them as ${SUMMARY_FILE}.`,
  `${SALES}加一行合计，另存为${SUMMARY_FILE}`, `生成${SALES}的汇总，另存为${SUMMARY_FILE}`, `先看${SALES}，再做${SUMMARY_FILE}`, `按区域汇总，另存为${SUMMARY_FILE}，${SALES}不要动`,
  `Please take ${SALES}, total the sales by region and save the result as ${SUMMARY_FILE}. Do not change ${SALES}.`, `Create a summary of ${SALES} and save it as ${SUMMARY_FILE}.`,
  `生成${SUMMARY_FILE}，${SALES}是原始数据`, `${SALES}不要改动，汇总后另存为${SUMMARY_FILE}`, `Create ${SUMMARY_FILE} without changing ${SALES}.`,
];
const reports = ['no_output', 'model_error'] as const;
const list = (outputs: string[], inputs = [SALES]): RequestedOutputs[] => [{ outputs: outputs.map((file) => ({ format: 'xlsx', file })), inputs }];

setUpTaskReports();

beforeEach(async () => {
  letHostFinalizeReports();
  await saveEarlier(SALES);
});

describe('the file is delivered, and only the report failed: completed, one note, no warning', () => {
  const requests: Array<[request: string, files?: string[]]> = [
    [`读取${SALES}，按区域汇总销售额，另存为 ${SUMMARY_FILE}。`],
    [`读取${SALES}，按区域汇总销售额，保存到 ${IN_FOLDER}。`, [IN_FOLDER]],
    [`在后台读取${SALES}，按区域汇总，结果存为${SUMMARY_FILE}，做完告诉我。`],
    [`把${SALES}按区域汇总，另存为${SUMMARY_FILE}。`],
    [`用${SALES}做一份区域汇总，保存为 ${SUMMARY_FILE}。`],
    [`读取 ${SALES}，按区域汇总销售额，另存为 ${SUMMARY_FILE}。`],
    [`用 \`delegate_task\` 在后台读取${SALES}，按区域汇总销售额，另存为${SUMMARY_FILE}，做完告诉我。`],
    [`麻烦帮我看一下${SALES}，生成一份${SUMMARY_FILE}`],
    [`按区域汇总${SALES}里的销售额，存到${IN_FOLDER}`, [IN_FOLDER]],
    [`汇总 ${SALES}，另存为 ${SUMMARY_FILE}。`],
    [`把${SALES}按区域汇总，生成${SUMMARY_FILE}和明细.xlsx。`, [SUMMARY_FILE, '明细.xlsx']],
  ];
  const lists = ['with a list', 'without a list'] as const;

  it.each(requests.flatMap(([request, files = [SUMMARY_FILE]]) => lists.flatMap((listing) => reports.map((report) => ({ request, files, listing, report })))))(
    '$request ($listing, $report)', async ({ request, files, listing, report }) => {
      const [task] = await askInBackground(request, 1, listing === 'with a list' ? list(files) : []);
      for (const file of files) await deliver(task, join(workspace, file));
      await finish(task, 'completed', report);
      expectDelivered(task);
    });

  it.each([
    // where the workbook comes from
    `用附件${SALES}汇总，输出到${SUMMARY_FILE}`, `数据在${SALES}，按区域汇总，另存为${SUMMARY_FILE}`, `数据源是${SALES}，按区域汇总成${SUMMARY_FILE}`,
    `源文件：${SALES}，输出文件：${SUMMARY_FILE}`, `源文件为${SALES}，结果文件为${SUMMARY_FILE}`, `我上传了${SALES}，请按区域汇总，另存为${SUMMARY_FILE}`,
    `这是${SALES}，按区域汇总，另存为${SUMMARY_FILE}`, `按区域汇总，另存为${SUMMARY_FILE}，数据来自${SALES}`, `工作区里有个文件叫${SALES}，按区域汇总，另存为${SUMMARY_FILE}`,
    `输入${SALES}，输出${SUMMARY_FILE}`, `在${SALES}里找出各区域的总额，另存为${SUMMARY_FILE}`, `给${SALES}按区域做个汇总，存为${SUMMARY_FILE}`,
    // the workbook must not change
    `读取${SALES}，按区域汇总，另存为 ${SUMMARY_FILE}，不要改动${SALES}。`, `别动${SALES}，按区域汇总，结果放进${SUMMARY_FILE}`, `读取${SALES}，按区域汇总，另存为${SUMMARY_FILE}，保留${SALES}`,
    // where the summary goes
    `读取${SALES}，按区域汇总，结果是${SUMMARY_FILE}`, `读取${SALES}，按区域汇总，文件名${SUMMARY_FILE}`, `读取${SALES}，按区域汇总，再给我一份${SUMMARY_FILE}`,
    `另外还需要${SUMMARY_FILE}`, `根据“${SALES}”按区域汇总，存为“${SUMMARY_FILE}”`,
  ].flatMap((request) => [{ request, listing: 'with a list', contracts: list([SUMMARY_FILE]) }, { request, listing: 'without a list', contracts: [] }]))(
    'other wording: $request ($listing)', async ({ request, contracts }) => {
      const [task] = await askInBackground(request, 1, contracts);
      await deliver(task, join(workspace, SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expectDelivered(task);
    });

  it.each([
    `读取${SALES}，只留华东，再给我一份华东${SALES}`, `我要一份华东${SALES}，数据来自${SALES}`, `整理出华东${SALES}`,
    `读取${SALES}，另存为 华东${SALES}，不要改动${SALES}`,
  ])('a file whose name ends like the workbook: %s', async (request) => {
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, `华东${SALES}`));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each([`读取${SALES}，另存为`, `读取${SALES}，另存为 `, `用${SALES}，按区域汇总，再给我一份`])('a new file whose name starts with 更新: %s…', async (wording) => {
    const [task] = await askInBackground(`${wording}更新${SALES}`);
    await deliver(task, join(workspace, `更新${SALES}`));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each(MATERIAL.flatMap((request) => reports.map((report) => ({ request, report }))))('the workbook is only the material: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  // The shared parser knows none of these file types.
  it.each(['csv', 'md', 'txt', 'json'].flatMap((type) => [`${SALES}按区域汇总，另存为汇总.${type}`, `${SALES} needs totals by region, save them as 汇总.${type}.`].flatMap((request) => [
    { request, type, listing: 'no list', contracts: [] }, { request, type, listing: 'a list without inputs', contracts: list([`汇总.${type}`], []) },
  ])))('the workbook is only the material: $request ($listing)', async ({ request, type, contracts }) => {
    const [task] = await askInBackground(request, 1, contracts);
    await deliver(task, join(workspace, `汇总.${type}`));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it('a .csv from the list is there, and no tool call recorded it', async () => {
    const [task] = await askInBackground(`${SALES}按区域汇总，另存为汇总.csv`, 1, list(['汇总.csv'], []));
    await writeFile(join(workspace, '汇总.csv'), '华东,169000');
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each(reports)('two workbooks to read, separated by a comma (%s)', async (report) => {
    await saveEarlier(LAST_YEAR);
    const [task] = await askInBackground(`${SALES}，${LAST_YEAR}，对比后生成${SUMMARY_FILE}`);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each([`华东${SALES}`, `更新${SALES}`])('two workbooks to read, one name ends like the other: %s', async (longer) => {
    await saveEarlier(longer);
    const [task] = await askInBackground(`读取${SALES}，对比${longer}，告诉我差异`);
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it('the old .htm is the material for the new .html', async () => {
    await saveEarlier('首页.htm');
    const [task] = await askInBackground('首页.htm 按区域整理一下，生成 首页.html');
    await deliver(task, join(workspace, '首页.html'));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each(['保存', '另存', '存放', '转移'])('把 … %s到 reports/', async (verb) => {
    const [task] = await askInBackground(`把 ${SUMMARY_FILE} ${verb}到 reports/ 里。`);
    await deliver(task, join(workspace, IN_FOLDER));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each(reports)('two workbooks to read, joined without a space (%s)', async (report) => {
    await saveEarlier(LAST_YEAR);
    const [task] = await askInBackground(`根据${SALES}和${LAST_YEAR}做对比，保存为${SUMMARY_FILE}。`);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each(reports)('a path to read, without a space (%s)', async (report) => {
    await saveEarlier(`数据/${SALES}`);
    const [task] = await askInBackground(`读取数据/${SALES}，按区域汇总，另存为${SUMMARY_FILE}。`, 1, list([SUMMARY_FILE], [`数据/${SALES}`]));
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each(IN_PLACE.flatMap((request) => reports.map((report) => ({ request, report }))))('the workbook itself is changed: $request ($report)', async ({ request, report }) => {
    await saveEarlier(LAST_YEAR);
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, SALES));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each(reports)('the workbook to read is not in the project (%s)', async (report) => {
    await rm(join(workspace, SALES));
    const [task] = await askInBackground(`在后台读取${SALES}，按区域汇总，另存为${SUMMARY_FILE}。`);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each(reports)('only an answer is asked for, no file (%s)', async (report) => {
    const [task] = await askInBackground(`读取${SALES}，告诉我华东的总额。`);
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each([
    `读取${SALES}，告诉我华东的总额，不要改动文件。`, `读取${SALES}，告诉我华东的总额，不要生成${SUMMARY_FILE}。`, `读取${SALES}，告诉我华东的总额，不要另存为汇总表.xlsx。`,
  ])('only an answer is asked for, and nothing may be written: %s', async (request) => {
    const [task] = await askInBackground(request);
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });
});

describe('a file the user asked for was not saved: stays failed', () => {
  it.each([
    ['the summary', `读取${SALES}，按区域汇总销售额，另存为 ${SUMMARY_FILE}。`, SUMMARY_FILE],
    ['the summary, no space at all', `把${SALES}按区域汇总，另存为${SUMMARY_FILE}。`, SUMMARY_FILE],
    ['a name that ends like the workbook', `读取${SALES}，只留华东，另存为 华东${SALES}。`, `华东${SALES}`],
    ['a name that ends like the workbook, no space', `读取${SALES}，只留华东，生成华东${SALES}。`, `华东${SALES}`],
    ['a name that starts with a verb', `读取${SALES}，按区域汇总，另存为 汇总${SALES}。`, `汇总${SALES}`],
    ['a name that starts with a verb, no space', `读取${SALES}，按区域汇总，生成汇总${SALES}。`, `汇总${SALES}`],
    ['the summary behind other wording', `在后台读取${SALES}，按区域汇总，结果存为${SUMMARY_FILE}，做完告诉我。`, SUMMARY_FILE],
    ['the summary in a folder, no space', `把${SALES}按区域汇总，存到${IN_FOLDER}。`, IN_FOLDER],
  ].flatMap(([name, request, file]) => [
    { name, request, listing: 'the list has it', contracts: list([file]), named: [file] },
    // The lines name only files from the list.
    { name, request, listing: 'the list misses it', contracts: list([]), named: [] },
    { name, request, listing: 'no list', contracts: [], named: [file] },
  ]).flatMap((row) => reports.map((report) => ({ ...row, report }))))('$name, $listing ($report)', async ({ request, contracts, named, report }) => {
    const [task] = await askInBackground(request, 1, contracts);
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies().join('\n').match(/^- .* · 未核实$/gm) ?? []).toEqual(named.map((file) => `- ${file} · 未核实`));
  });

  it.each([
    ['the workbook is to be saved under its own name', `读取${SALES}，加一行合计，保存为${SALES}。`],
    ['the workbook is to be updated', `更新${SALES}。`],
    // The parser alone takes these two for files to read, or for no request to save anything.
    ['a file to save behind "check first"', `读取${SALES}，先检查有没有空行，再保存到${IN_FOLDER}，检查一遍。`],
    ['a file to save behind "do not change it"', `读取${SALES}，先检查有没有空行，再保存到${SUMMARY_FILE}，不要改动${SALES}`],
    ['a copy whose name starts with a verb', `读取${SALES}，按区域汇总，再给我一份汇总${SALES}`],
    ['one of two files is to be updated', `更新${SUMMARY_FILE}，还有${SALES}`],
    ['the workbook is to be saved under its own name, and the list has it as an input only', `读取${SALES}，加一行合计，保存为${SALES}。`, list([])],
  ])('%s', async (_name, request, contracts: RequestedOutputs[] = []) => {
    const [task] = await askInBackground(request, 1, contracts);
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it.each([
    `更新${SALES}，另外生成${SUMMARY_FILE}`, `更新 ${SALES}，另外生成 ${SUMMARY_FILE}`, `${SALES}加一行合计，另外生成${SUMMARY_FILE}`, `把${SALES}加一行合计，另外生成${SUMMARY_FILE}`,
    `把 ${SALES} 加一行合计，另外生成 ${SUMMARY_FILE}`, `${SALES}需要一行合计，另外生成${SUMMARY_FILE}`, `生成${SUMMARY_FILE}，${SALES}也更新一下`, `修改我上传的${SALES}，另外生成${SUMMARY_FILE}`,
    `要更新的文件：${SALES}、${SUMMARY_FILE}`, `按区域汇总，生成 ${SUMMARY_FILE} 和 ${SALES}`, `Update ${SALES} and create ${SUMMARY_FILE}.`, `${SALES} needs a total row. Also create ${SUMMARY_FILE}.`,
    `${SALES}改一下表头，生成${SUMMARY_FILE}`, `读取${SALES}，加一行合计，另外生成${SUMMARY_FILE}`, `Save the totals to ${SALES} and create ${SUMMARY_FILE}.`, `需要的文件：${SUMMARY_FILE}，${SALES}`,
    `生成${SUMMARY_FILE}，${SALES}不用改格式，加一行合计`, `生成${SUMMARY_FILE}，${SALES}不用改，只更新数字`,
  ].flatMap((request) => reports.map((report) => ({ request, report }))))('the workbook is to change as well, and only the other file is saved: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies()).toEqual([`- ${SALES} · 未核实`]);
  });

  it.each([
    ['the workbook is to change as well', `更新${SALES}，另外生成汇总.csv`, '汇总.csv'],
    ['the file was saved and is gone', `${SALES}按区域汇总，另存为汇总.csv`, undefined],
    ['the saved file only ends like the one asked for', `${SALES}按区域汇总，另存为data.csv`, 'a.csv'],
  ])('a .csv is saved: %s', async (_case, request, saved) => {
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, saved ?? '汇总.csv'));
    if (!saved) await rm(join(workspace, '汇总.csv'));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it('two workbooks to change, and only the other file is saved: both are named', async () => {
    await saveEarlier(LAST_YEAR);
    const [task] = await askInBackground(`更新${SALES}，${LAST_YEAR}，另外生成${SUMMARY_FILE}`);
    await deliver(task, join(workspace, SUMMARY_FILE));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
    expect(visibleReplies()).toEqual([`- ${SALES} · 未核实\n- ${LAST_YEAR} · 未核实`]);
  });

  it.each(MATERIAL.flatMap((request) => reports.map((report) => ({ request, report }))))('nothing is saved: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request);
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · 未核实`]);
  });

  it.each([`${SALES}加一行合计`, `${SALES} 更新一下`].flatMap((request) => reports.map((report) => ({ request, report }))))('the workbook opens the sentence and is not changed: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request);
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies()).toEqual([`- ${SALES} · 未核实`]);
  });

  it.each(['保存', '另存', '存放', '转移'].flatMap((verb) => [[verb, SUMMARY_FILE], [verb, `${SUMMARY_FILE} 和 b.xlsx`]]))('把 … %s到 reports/: %s, not all of it is there', async (verb, files) => {
    const [task] = await askInBackground(`把 ${files} ${verb}到 reports/ 里。`);
    if (files.includes('b.xlsx')) await deliver(task, join(workspace, 'reports/b.xlsx'));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it('a file behind 保存到 and a space, which the parser takes for an input', async () => {
    const [task] = await askInBackground(`用 ${SALES} ，不要改动它，保存到 ${SUMMARY_FILE} `);
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it.each(IN_PLACE)('the workbook itself is not changed: %s', async (request) => {
    await saveEarlier(LAST_YEAR);
    const [task] = await askInBackground(request);
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it.each([
    `检查汇总${SALES}，再存为汇总${SALES}。`,
    `汇总${SALES}重新做一份。`,
  ])('a file that exists under the longer name keeps that name: %s', async (request) => {
    await saveEarlier(`汇总${SALES}`);
    const [task] = await askInBackground(request);
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it.each(['读取说明.xlsx', '结果汇总.xlsx', '更新记录.xlsx', '输出清单.xlsx'])('a new file keeps its whole name: %s', async (file) => {
    const [task] = await askInBackground(`把${SALES}按区域汇总，另存为 ${file}。`);
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
    expect(visibleReplies().join('\n')).toContain(`- ${file} · 未核实`);
  });

  it.each([[SUMMARY_FILE, '明细.xlsx'], ['明细.xlsx', SUMMARY_FILE]])('two files to save, joined without a space, only %s is there', async (saved, missing) => {
    const [task] = await askInBackground(`读取${SALES}，生成${SUMMARY_FILE}和明细.xlsx。`);
    await deliver(task, join(workspace, saved));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
    expect(visibleReplies()).toEqual([`- ${missing} · 未核实`]);
  });
});

// What the task lists, saved or found in the project says which file is meant. No wording has to be known for that.
const REGION_TOTALS = '区域汇总.xlsx';
const SAVING = [
  '出一份', '按区域出一份', '出个', '弄一份', '弄个', '搞一份', '整一份', '拉一份', '汇总到', '统计到', '整理到', '归到', '起名', '最后得到', '结果放', '发我', '准备一份', '来一份', '交一份', '完成',
  '折腾出', '攒一份最新的',
];
const READING = ['瞅瞅', '照着', '围绕', '过一遍', '捋一捋', '手上这份'];
const UNLISTED_REQUESTS = [
  ...SAVING.map((wording) => `读取 ${SALES}，按区域算总额，${wording}${REGION_TOTALS}。`),
  ...READING.map((wording) => `${wording}${SALES}，按区域算总额，另存为 ${REGION_TOTALS}。`),
  `把${SALES}整理一下，按区域出一份${REGION_TOTALS}，在后台做，做完告诉我`,
];

describe('wording that is on no word list', () => {
  const TOTALS = REGION_TOTALS;
  const cases = UNLISTED_REQUESTS.flatMap((request) => [{ request, listing: 'with a list', contracts: list([TOTALS]) }, { request, listing: 'without a list', contracts: [] }])
    .flatMap((row) => reports.map((report) => ({ ...row, report })));

  it.each(cases)('delivered: $request ($listing, $report)', async ({ request, contracts, report }) => {
    const [task] = await askInBackground(request, 1, contracts);
    await deliver(task, join(workspace, TOTALS));
    await finish(task, 'completed', report);
    expectDelivered(task);
  });

  it.each(cases)('missing: $request ($listing, $report)', async ({ request, contracts, report }) => {
    const [task] = await askInBackground(request, 1, contracts);
    await finish(task, 'completed', report);
    expectFailed(task);
    expect(visibleReplies()).toHaveLength(1);
    expect(visibleReplies()[0]).toContain(`${TOTALS} · 未核实`);
  });

  it.each([
    [`读取 ${SALES}，汇总到${IN_FOLDER}`, IN_FOLDER, IN_FOLDER], [`读取 ${SALES}，汇总到${IN_FOLDER}`, SUMMARY_FILE, IN_FOLDER],
    [`在reports文件夹里出一份${SUMMARY_FILE}`, IN_FOLDER, IN_FOLDER], [`读取 ${SALES}，结果放到 一份${TOTALS}`, TOTALS, TOTALS], [`读取 ${SALES}，save it as${TOTALS}`, TOTALS, TOTALS],
    [`读取 ${SALES}，出一份${TOTALS}，生成后发我${TOTALS}`, TOTALS, TOTALS],
    // The task finished, and the user can open its file.
    [`读取 ${SALES}，生成华东${TOTALS}`, TOTALS, TOTALS],
  ])('delivered: %s, the list says %s, saved as %s', async (request, listed, saved) => {
    const [task] = await askInBackground(request, 1, list([listed]));
    await deliver(task, join(workspace, saved));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each([
    `读取 ${SALES}，生成汇总.xlsx和华东汇总.xlsx`, `读取 ${SALES}，出汇总.xlsx，再出一份华东汇总.xlsx`, `读取 ${SALES}，生成 华东汇总.xlsx 和 汇总.xlsx`, `读取 ${SALES}，生成华东汇总.xlsx，再生成华南汇总.xlsx`,
    `读取 ${SALES}，出华东汇总.xlsx、华南汇总.xlsx`, `读取 ${SALES}，出一份汇总.xlsx，再弄一份华东${SALES}`, `读取 ${SALES}，出一份汇总.xlsx和华东${SALES}`, `瞅瞅${SALES}，出一份汇总.xlsx，生成华东${SALES}`,
  ].flatMap((request) => reports.map((report) => ({ request, report }))))('one file does not count for two: $request ($report)', async ({ request, report }) => {
    const [task] = await askInBackground(request, 1, list(['汇总.xlsx']));
    await deliver(task, join(workspace, '汇总.xlsx'));
    await finish(task, 'completed', report);
    expectFailed(task);
  });

  it.each([
    [`瞅瞅${SALES}加一行合计，另外生成${TOTALS}`, SALES], [`瞅瞅${SALES}，出一份${TOTALS}和明细.xlsx`, '明细.xlsx'],
  ])('something else is missing: %s', async (request, missing) => {
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, TOTALS));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
    expect(visibleReplies()).toEqual([`- ${missing} · 未核实`]);
  });

  it.each([`汇总到华东${SALES}`, `弄华东${SALES}`])('nothing is saved, and the list names only a format: %s', async (request) => {
    const [task] = await askInBackground(request, 1, [{ outputs: [{ format: 'xlsx' }], inputs: [SALES] }]);
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it('a.xlsx is no part of data.xlsx', async () => {
    const [task] = await askInBackground(`读取 ${SALES}，折腾出data.xlsx`, 1, list(['a.xlsx']));
    await deliver(task, join(workspace, 'a.xlsx'));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
  });

  it.each([[], [{ outputs: [{ format: 'xlsx' }], inputs: [SALES] }]] as RequestedOutputs[][])('no tool call recorded the saved file (list: %j)', async (...contracts) => {
    const [task] = await askInBackground(`瞅瞅${SALES}，按区域弄一份${TOTALS}`, 1, contracts.filter(Boolean));
    await writeFile(join(workspace, TOTALS), 'totals');
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  describe('the list says read-only', () => {
    const readOnly: RequestedOutputs[] = [{ outputs: [], inputs: [SALES], readOnly: true }];
    it.each(reports)('an answer is enough (%s)', async (report) => {
      const [task] = await askInBackground(`瞅瞅${SALES}，告诉我华东的总额`, 1, readOnly);
      await finish(task, 'completed', report);
      expectDelivered(task);
    });
    // Another task may make the table. This one was to read, and the workbook it read is there.
    it.each(reports)('the workbook in the request is not missing, although a table is wished for as well (%s)', async (report) => {
      const [task] = await askInBackground(`瞅瞅${SALES}，出一份表格`, 1, readOnly);
      await finish(task, 'completed', report);
      expectDelivered(task);
    });
    it.each([`瞅瞅${SALES}，出一份${TOTALS}`, `瞅瞅${SALES}，出一份华东${SALES}`])('the user asked for a file all the same: %s', async (request) => {
      const [task] = await askInBackground(request, 1, readOnly);
      await finish(task, 'completed', 'model_error');
      expectFailed(task);
    });
  });
});

/** Only a comma or 和 between the old workbook and the new file. A list of files to save, or one clause and the next. */
describe('the two names stand next to each other', () => {
  const TOTALS = REGION_TOTALS;
  const rows = (requests: string[]) => requests.flatMap((request) => [{ listing: 'no list', contracts: [] }, { listing: 'a list', contracts: [{ outputs: [{ format: 'xlsx', file: TOTALS }], inputs: [] }] as RequestedOutputs[] }]
    .flatMap((row) => reports.map((report) => ({ request, report, ...row }))));
  const saveTotals = async ({ request, contracts, report }: ReturnType<typeof rows>[number]) => {
    const [task] = await askInBackground(request, 1, contracts);
    await deliver(task, join(workspace, TOTALS));
    await finish(task, 'completed', report);
    return task;
  };

  it.each(rows([
    `瞅瞅${SALES}，${TOTALS}给我就行`, `读取${SALES}，${TOTALS}做好发我`, `数据在${SALES}，${TOTALS}按区域做`, `瞅瞅${SALES}，${TOTALS}再加个合计`, `瞅瞅${SALES}；${TOTALS}给我就行`, `${SALES}，${TOTALS}给我就行`,
    `出一份${TOTALS}，${SALES}里的数据别漏`, `生成${TOTALS}，${SALES}有明细`, `对比${SALES}和${TOTALS}`, `Look at ${SALES}, ${TOTALS} should have the totals.`, `Go over ${SALES}, ${TOTALS} is what I need.`,
  ]))('the workbook is only the material: $request ($listing, $report)', async (row) => {
    expectDelivered(await saveTotals(row));
  });

  it.each(rows([
    `更新${SALES}，${TOTALS}`, `更新 ${TOTALS}，${SALES}`, `更新${TOTALS}，${SALES}，做完告诉我`, `${SALES}，${TOTALS}都要更新`, `把${SALES}，${TOTALS}加一行合计`, `看看${SALES}，${TOTALS}都更新一下`, `需要更新的文件：${TOTALS}，${SALES}`,
    `导出${SALES}和${TOTALS}`, `${SALES}和${TOTALS}更新一下`, `Update ${TOTALS}, ${SALES}.`, `Save ${SALES} and ${TOTALS}.`,
  ]))('both were asked for: $request ($listing, $report)', async (row) => {
    expectFailed(await saveTotals(row));
  });
});

describe('the user writes out where a file goes, or what its whole name is', () => {
  const PART = '汇总.xlsx';
  const WHOLE = `华东${PART}`;
  // The lines name only files from the list.
  const contracts = [{ listing: 'no list', contract: [], lines: [`- ${WHOLE} · 未核实`] }, { listing: 'a list', contract: list([PART]), lines: [] }];
  const named = [`按区域汇总${SALES}，文件名必须是“${WHOLE}”`, `按区域汇总${SALES}，文件名必须是${WHOLE}`, `按区域汇总${SALES}，存成「${WHOLE}」`, `读取 ${SALES}，另存为"${WHOLE}"`].flatMap((request) => contracts.map((row) => ({ request, ...row })));

  it.each(named)('another name is not that file: $request ($listing)', async ({ request, contract, lines }) => {
    const [task] = await askInBackground(request, 1, contract);
    await deliver(task, join(workspace, PART));
    await finish(task, 'completed', 'model_error');
    expectFailed(task);
    expect(visibleReplies()).toEqual(lines);
  });

  it.each(named)('the file is there: $request ($listing)', async ({ request }) => {
    const [task] = await askInBackground(request, 1, list([WHOLE]));
    await deliver(task, join(workspace, WHOLE));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each([`老板说“按区域出一份${PART}”`, `老板说"按区域"弄${PART}`, `老板说“按区域弄${PART}，做完告诉他”`].flatMap((request) => contracts.map((row) => ({ request, ...row }))))('a quoted wish is still a wish: $request ($listing)', async ({ request, contract }) => {
    const [task] = await askInBackground(request, 1, contract);
    await deliver(task, join(workspace, PART));
    await finish(task, 'completed', 'model_error');
    expectDelivered(task);
  });

  it.each([['Save ./report.xlsx.', 'report.xlsx', 'completed'], ['Save ./report.xlsx.', 'drafts/report.xlsx', 'error'], [`按区域汇总${SALES}，保存到./report.xlsx`, 'drafts/report.xlsx', 'error']])('%s, saved as %s: %s', async (request, saved, status) => {
    await mkdir(join(workspace, 'drafts'));
    const [task] = await askInBackground(request);
    await deliver(task, join(workspace, saved));
    await finish(task, 'completed', 'model_error');
    expect(stored).toEqual([status]);
    expect(visibleReplies()).toEqual(status === 'error' ? [expect.stringMatching(/^- report\.xlsx · (?:未核实|not verified)$/)] : []);
  });

  it.each([['an empty folder', [], 'error'], ['a file further down', ['archive/2023/sales.xlsx'], 'completed']] as const)('reports/ holds %s', async (_name, files, status) => {
    await mkdir(join(workspace, 'reports/archive'), { recursive: true });
    await mkdir(join(workspace, 'drafts'));
    for (const file of files) await saveEarlier(`reports/${file}`);
    const [task] = await askInBackground(`Save the totals by region in reports/ as ${SUMMARY_FILE}.`);
    await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
    await finish(task, 'completed', 'model_error');
    expect(stored).toEqual([status]);
  });
});

// When the report breaks off, the task's own last message stays the only answer the user sees.
describe('the last message of the task itself', () => {
  const TOTALS = REGION_TOTALS;
  async function lastMessage(request: string, saved: string[], source: 'delegated-task' | null, reply: string, requestedOutputs?: RequestedOutputs): Promise<string> {
    add('user', request, { timestamp: Date.now() - 1_000 });
    add('user', '按区域汇总', { isMeta: true, metadata: source ? { relayedInput: { source, taskId: 'task' } } : undefined });
    add('assistant', '', { toolCalls: [{ id: 'call', name: 'Bash', arguments: { command: 'python3 totals.py' } }] });
    add('tool', '', { toolResults: [{ toolCallId: 'call', success: true, output: '' }] });
    for (const file of saved) await writeFile(join(workspace, file), 'totals');
    const message = { id: 'reply', role: 'assistant' as const, content: reply, timestamp: Date.now() };
    await reconcileFinalOutputs({ sessionId: 'session', workingDirectory: workspace, messages, requestedOutputs } as unknown as Parameters<typeof reconcileFinalOutputs>[0], message);
    return message.content.slice(reply.length).trim();
  }

  it.each([
    `瞅瞅${SALES}，按区域弄一份${TOTALS}，做完告诉我`, `把${SALES}整理一下，按区域出一份${TOTALS}`, `${SALES}按区域汇总，另存为${TOTALS}`, `${SALES} needs totals by region, save them as ${TOTALS}.`,
  ])('no warning about a file that is there: %s', async (request) => {
    expect(await lastMessage(request, [TOTALS], 'delegated-task', `Saved as ${TOTALS}.`)).toBe('');
  });

  it.each([
    [`瞅瞅${SALES}，生成 ${TOTALS} 和明细.xlsx`, [TOTALS], '明细.xlsx'], [`更新 ${SALES}，另外生成 ${TOTALS}`, [TOTALS], SALES],
  ])('a missing file is named: %s', async (request, saved, missing) => {
    expect(await lastMessage(request, saved, 'delegated-task', `Saved as ${TOTALS}.`)).toBe(`- ${missing} · 未核实`);
  });

  it.each([[true, ''], [false, `${TOTALS} · 未核实`]])('the list names only a format, saved: %s', async (saved, lines) => {
    const message = await lastMessage(`瞅瞅${SALES}，按区域弄一份${TOTALS}`, saved ? [TOTALS] : [], 'delegated-task', `Saved as ${TOTALS}.`, { outputs: [{ format: 'xlsx' }], inputs: [SALES] });
    expect(message).toContain(lines);
    expect(message.includes('未核实')).toBe(!saved);
  });

  it('a saved file that the reply does not mention still gets its link', async () => {
    expect(await lastMessage(`生成 ${TOTALS} 和 明细.xlsx`, [TOTALS, '明细.xlsx'], 'delegated-task', `Saved as ${TOTALS}.`)).toBe('- [明细.xlsx](!open:明细.xlsx)');
  });

  it('a turn in the chat itself is checked as before', async () => {
    expect(await lastMessage(`${SALES}按区域汇总，另存为 ${TOTALS}`, [TOTALS], null, `Saved as ${TOTALS}.`)).toBe(`- ${SALES} · 未核实`);
  });
});

/** Without a list the task is given the user's own words, and its closing check reads the file names from them. */
describe('the closing check of the task itself', () => {
  const TOTALS = REGION_TOTALS;
  async function missing(request: string, saved: string[], source: 'delegated-task' | null = 'delegated-task', requestedOutputs?: RequestedOutputs): Promise<string[]> {
    const command = { toolCalls: [{ id: 'call', name: 'Bash', arguments: { command: 'python3 totals.py' } }] };
    add('user', request, { timestamp: Date.now() - 1_000, isMeta: source !== null, metadata: source ? { relayedInput: { source, taskId: 'task' } } : undefined });
    add('assistant', '', command);
    add('tool', '', { toolResults: [{ toolCallId: 'call', success: true, output: saved.map((file) => `saved ${join(workspace, file)}`).join('\n') }] });
    for (const file of saved) await writeFile(join(workspace, file), 'totals');
    // The second round comes after the prompt that asks the model to repair the first one.
    const check = () => runDeliverableDiskCheckGate({ workingDirectory: workspace, messages, requestedOutputs, finalText: `已保存 ${saved.join('、')}。`, repairsUsed: 0 });
    const first = await check();
    add('system', '<deliverable-disk-check>');
    expect((await check()).missing).toEqual(first.missing);
    return first.missing.map(({ claim }) => claim.claimed);
  }

  // This check looks at a request only when it knows one of its verbs: 在后台做.
  const requests = [...SAVING.map((wording) => `把${SALES}按区域算总额，${wording}${TOTALS}，在后台做`), ...READING.map((wording) => `${wording}${SALES}，按区域算总额，另存为 ${TOTALS}，在后台做`)];

  it.each(requests)('the file is there: %s', async (request) => {
    expect(await missing(request, [TOTALS])).toEqual([]);
  });

  it.each(requests)('another file is there: %s', async (request) => {
    expect((await missing(request, ['备注.xlsx'])).join()).toContain(TOTALS);
  });

  it.each([
    [`瞅瞅${SALES}，生成${TOTALS}和明细.xlsx，在后台做`, '明细.xlsx'], [`瞅瞅${SALES}，出一份${TOTALS}，再弄一份明细.xlsx，在后台做`, '明细.xlsx'], [`更新${SALES}，另外出一份${TOTALS}，在后台做`, SALES],
  ])('one of two files is missing: %s', async (request, file) => {
    const [name, ...others] = await missing(request, [TOTALS]);
    expect(name).toContain(file);
    expect(others).toEqual([]);
  });

  it('a file on the list is not the one of that name in a folder', async () => {
    await mkdir(join(workspace, 'out'));
    expect(await missing(`按区域出一份${TOTALS}`, [`out/${TOTALS}`], 'delegated-task', list([TOTALS])[0])).toEqual([TOTALS]);
  });

  it('a question asks for no file', async () => {
    expect(await missing(`帮我算一下${SALES}里各区域的总额，在后台做`, [])).toEqual([]);
  });

  it('a file at another place is not the one written out', async () => {
    await mkdir(join(workspace, 'drafts'));
    expect(await missing('做一份报告，保存到 ./report.xlsx', ['drafts/report.xlsx'])).toEqual(['report.xlsx']);
  });

  it('a turn in the chat itself is checked as before', async () => {
    expect(await missing(`瞅瞅${SALES}，出一份${TOTALS}，做完告诉我`, [TOTALS], null)).toEqual([`瞅瞅${SALES}`, `出一份${TOTALS}`]);
  });
});

it('a long list of joined file names does not take exponential time', () => {
  // Twice the time for every further name would be half a minute here.
  const names = Array.from({ length: 24 }, (_, index) => `明细${index}.xlsx`).join('和');
  const { targets } = separateFileNames(`根据${names}和${SALES}做对比，另存为汇总.xlsx`, { isOutput: () => false, isKnown: (file) => file === SALES, hasDelivered: false });
  expect(targets).toContain('汇总.xlsx');
  expect(targets).not.toContain(`和${SALES}`);
}, 5_000);
