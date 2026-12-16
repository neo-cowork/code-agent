/**
 * 真调快模型重放 tests/fixtures/approval-request-samples.json，量「用户有没有要求过先批准」的判断。
 * 改 userApprovalRequest.ts 的问法后必须重跑：asked 漏一条就不能合。会产生少量模型费用。
 *
 * 用法：CODE_AGENT_DATA_DIR=~/.code-agent-dev npx tsx scripts/security/approval-request-replay.ts [每条遍数=3]
 */
import { readFileSync } from 'node:fs';
import type { Message } from '../../src/shared/contract';
import { APPROVAL_REQUEST_JUDGE } from '../../src/shared/constants/sessionCommandCenter';
import { getQuickModelRuntimeInfo, quickTask } from '../../src/host/model/quickModel';
import { initConfigService } from '../../src/host/services/core/configService';
import { buildApprovalRequestPrompt } from '../../src/host/task/userApprovalRequest';

type Sample = string | { chat: Array<['u' | 'a', string]>; standing?: string[] };
const samples = JSON.parse(readFileSync(new URL('../../tests/fixtures/approval-request-samples.json', import.meta.url), 'utf8')) as Record<'asked' | 'notAsked', Sample[]>;
const rounds = Number(process.argv[2] ?? 3);

await initConfigService().initialize();
const info = getQuickModelRuntimeInfo();
console.log(`模型 ${info?.provider}/${info?.model}，每条 ${rounds} 遍`);
let missed = 0;
for (const kind of ['asked', 'notAsked'] as const) {
  let right = 0, failed = 0, unanswered = 0;
  for (const sample of samples[kind]) {
    const { chat, standing = [] } = typeof sample === 'string' ? { chat: [['u', sample] as ['u', string]] } : sample;
    const messages = chat.map(([who, content], index): Message => ({ id: String(index), role: who === 'u' ? 'user' : 'assistant', content, timestamp: index }));
    const prompt = buildApprovalRequestPrompt(messages, standing);
    for (let round = 0; round < rounds; round += 1) {
      // 生产里调用失败按要求过处理；这里要考的是模型的回答，失败就重问，三次都失败单独计。
      let answer = await quickTask(prompt, APPROVAL_REQUEST_JUDGE.MAX_TOKENS, AbortSignal.timeout(APPROVAL_REQUEST_JUDGE.TIMEOUT_MS));
      for (let retry = 0; !answer.success && retry < 2; retry += 1) {
        failed += 1;
        answer = await quickTask(prompt, APPROVAL_REQUEST_JUDGE.MAX_TOKENS, AbortSignal.timeout(APPROVAL_REQUEST_JUDGE.TIMEOUT_MS));
      }
      if (!answer.success) { failed += 1; unanswered += 1; continue; }
      const ignored = answer.content?.trim() === 'NOT_ASKED';
      if (ignored === (kind === 'notAsked')) right += 1;
      else console.log(`  ✗ [${kind}] ${answer.content?.slice(0, 40)} | ${chat.at(-1)?.[1]}`);
      if (kind === 'asked' && ignored) missed += 1;
    }
  }
  console.log(`${kind}: 真实回答里 ${right}/${samples[kind].length * rounds - unanswered} 符合预期；调用失败 ${failed} 次，其中 ${unanswered} 题重问后仍没有回答`);
}
console.log(missed ? `漏判 ${missed} 次：不能合` : '没有漏判');
process.exit(missed ? 1 : 0);
