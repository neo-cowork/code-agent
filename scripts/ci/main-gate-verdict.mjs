#!/usr/bin/env node
// 主线全量的唯一判决：前置作业只要有一个不是 success 就判红，并开或追评跟踪 issue。
// 超时的作业结果是 cancelled，不能当成没事。
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const { NEEDS_JSON, GATE_DRILL, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA } = process.env;
const results = Object.entries(JSON.parse(NEEDS_JSON ?? '{}')).map(([job, value]) => [job, value.result]);
if (!results.length) {
  console.error('[main-gate-verdict] ✗ 没有读到任何前置作业结果');
  process.exit(1);
}
const bad = results.filter(([, result]) => result !== 'success');
if (!bad.length) {
  console.log('[main-gate-verdict] ✓ 全部通过');
  process.exit(0);
}
for (const [job, result] of bad) console.error(`[main-gate-verdict] ✗ ${job}: ${result}`);

const drill = GATE_DRILL !== 'false';
const marker = drill ? 'main-full-gate-drill' : 'main-full-gate-red';
const title = drill ? `main 全量门演练，不是主线红（${marker}）` : `main 全量门红了（${marker}）`;
const body = [
  drill ? 'main 全量门演练产生的通知，不代表主线有问题。' : 'main 全量门失败（这道门不挡合并，需要人来看）。',
  '',
  `- commit: \`${GITHUB_SHA}\``,
  `- run: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  ...results.map(([job, result]) => `- ${job}: ${result}`),
  '',
  'cancelled 表示超时或被取消，这次没有判决；skipped 表示前面的作业没过，没有执行。',
  '',
  '修好后请手动关闭本 issue；再次失败会在这里追评论而不是新开。',
].join('\n');

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    console.error(`[main-gate-verdict] ✗ gh ${args.slice(0, 2).join(' ')} 失败：${result.error?.message ?? result.stderr.trim()}`);
    process.exit(1);
  }
  return result.stdout;
}

// GitHub 搜索会按词拆开匹配，演练与主线的标记可能互相命中，按标题再核一次。
const open = JSON.parse(gh(['issue', 'list', '--state', 'open', '--search', `${marker} in:title`, '--json', 'number,title']));
const existing = open.find((issue) => issue.title.includes(marker));
if (existing) {
  gh(['issue', 'comment', String(existing.number), '--body', body]);
  console.log(`commented on existing issue #${existing.number}`);
} else {
  gh(['issue', 'create', '--title', title, '--body', body]);
  console.log('opened a tracking issue');
}
process.exit(1);
