#!/usr/bin/env node
// 主线全量分片的两道核对：合并前三份 blob 要齐，合并后测试文件要与未分片名单一致。
// vitest 合并时少一份 blob 也退出 0，所以必须另外点名。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    blobs: { type: 'string' },
    shards: { type: 'string' },
    expected: { type: 'string' },
    report: { type: 'string' },
  },
});

function fail(lines) {
  for (const line of lines) console.error(`[main-gate-shards] ✗ ${line}`);
  process.exit(1);
}

const relative = (file) => path.relative(process.cwd(), path.resolve(file)).split(path.sep).join('/');

if (values.blobs && values.shards) {
  const count = Number(values.shards);
  if (!Number.isInteger(count) || count < 1) fail([`--shards 无效：${values.shards}`]);
  const missing = Array.from({ length: count }, (_, index) => `blob-${index + 1}.json`)
    .filter((name) => !existsSync(path.join(values.blobs, name)));
  if (missing.length) fail(missing.map((name) => `缺少分片报告 ${name}`));
  console.log(`[main-gate-shards] ✓ ${count} 份分片报告齐全`);
} else if (values.expected && values.report) {
  const expected = new Set(JSON.parse(readFileSync(values.expected, 'utf8')).map((entry) => relative(entry.file)));
  const ran = JSON.parse(readFileSync(values.report, 'utf8')).testResults.map((entry) => relative(entry.name));
  const actual = new Set(ran);
  if (!expected.size) fail(['未分片名单是空的']);
  const problems = [
    ...[...expected].filter((file) => !actual.has(file)).map((file) => `没有跑到 ${file}`),
    ...[...actual].filter((file) => !expected.has(file)).map((file) => `名单外的文件 ${file}`),
    ...ran.filter((file, index) => ran.indexOf(file) !== index).map((file) => `重复跑了 ${file}`),
  ];
  if (problems.length) fail(problems);
  console.log(`[main-gate-shards] ✓ ${expected.size} 个测试文件全部跑到，无重复`);
} else {
  fail(['用法：--blobs <目录> --shards <N> 或 --expected <list.json> --report <merged.json>']);
}
