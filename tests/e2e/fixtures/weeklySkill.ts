import { readFile, writeFile } from 'node:fs/promises';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { buildRoleContextBlock } from '../../../src/host/services/roleAssets/roleAssetService';
import { getRoleMemoriesDir } from '../../../src/host/services/roleAssets/roleAssetPaths';
import { memoryWriteModule } from '../../../src/host/tools/modules/lightMemory/memoryWrite';
import path from 'node:path';

async function run() {
  const [, , phase, suffix, output] = process.argv;
  const role = '溯真';
  const filename = `skill_weekly_${suffix}.md`;
  const other = `skill_budget_${suffix}.md`;
  const read = (file: string) => readFile(path.join(getRoleMemoriesDir(role), file), 'utf8');
  const context = async () => (await buildRoleContextBlock(role))?.split('\n').filter(line => line.includes(suffix));
  if (phase === 'restore') {
    await writeFile(output, JSON.stringify({ markdown: await read(filename), other: await read(other), context: await context() }, null, 2));
    return;
  }
  const db = getDatabase();
  await db.initialize();
  try {
    const handler = await memoryWriteModule.createHandler();
    const write = async (file: string, name: string, description: string, content: string) => {
      const result = await handler.execute({
        action: 'write', type: 'skill', filename: file, name, description, content,
      }, {
        sessionId: suffix, workingDir: process.cwd(), abortSignal: new AbortController().signal,
        logger: console, emit: () => undefined, subagent: { agentRole: role },
      }, async () => ({ allow: true }));
      if (!result.ok) throw new Error(result.error);
      return { output: result.output, markdown: await read(file), context: await context() };
    };
    const budget = await write(other, '费用核对', '每月核对发票。Keywords: invoices', '按日期整理发票。');
    const original = await write(filename, '团队周复盘', '周五复盘项目进度。Keywords: retro, blockers', '核对本周目标。\n记录阻塞项和负责人。');
    const overwrite = await write(filename, '团队周计划', '周一预测项目成本。Keywords: forecast, spend', '核对本周目标。\n估算下周支出。');
    await writeFile(output, JSON.stringify({ budget, original, overwrite }, null, 2));
  } finally {
    db.close();
  }
}

run().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
