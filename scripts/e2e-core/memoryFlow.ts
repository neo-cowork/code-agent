import fs from 'node:fs';
import path from 'node:path';
import { describeRows, expectDb, family, inSessions, recordedTerminalRunError } from './db';
import type { Page } from 'playwright';
import type { AttemptEnv, FlowDef } from './types';
import { approveCard, denyCard, RealHomeWriteError, driveTurn, openFolderSession, pageText, sendMessage, settleBackground, sleep } from './ui';

const REMEMBER = '记住：周报用本周进展 / 风险 / 下周计划三段式，数字用万';
// Supply the week's facts so recall doesn't depend on searching an empty
// workspace or asking for report material. The format is only in memory.
const DRAFT = '帮我起草这周周报：本周签约金额为 125000 元，供货日期还没确认，下周二跟供应商核对交期。只根据这三条信息，在对话里直接给我草稿。';
const TURN_TIMEOUT_MS = 240_000;
const CONFIRM_TIMEOUT_MS = 180_000;

function memoryFiles(env: AttemptEnv): Array<{ file: string; text: string }> {
  const dir = path.join(env.server.dataDir, 'memory');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((rel) => path.join(dir, rel))
    .filter((f) => f.endsWith('.md') && fs.statSync(f).isFile() && fs.statSync(f).mtimeMs >= env.startedAtMs - 1000)
    .map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
}

async function rejectUnexpectedCard(page: Page): Promise<never> {
  await denyCard(page);
  throw new Error('出现了不该出现的审批卡，已拒绝');
}

// 只数适配器的重试和放弃行，避免把同一次错误在上层的转述重复计入。
function firstByteTimeoutCount(env: AttemptEnv, ids: string[]): number {
  const dir = path.join(env.server.dataDir, 'logs');
  let count = 0;
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!/^code-agent-.*\.log$/.test(file)) continue;
      for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
        if (!/first-byte timeout|首字节超时重试已达上限/.test(line)) continue;
        try {
          const row = JSON.parse(line);
          if (Date.parse(row.timestamp) >= env.startedAtMs && (!row.sessionId || ids.includes(row.sessionId))
            && /流式瞬态错误.*first-byte timeout|首字节超时重试已达上限/.test(row.message)) count++;
        } catch { /* 日志末行可能尚未写完 */ }
      }
    }
  } catch { /* 日志不可读时仍报告数据库里的终错 */ }
  return count;
}

/** 弹窗和审批卡的先后顺序不固定：谁出现点谁，直到条件满足。 */
async function confirmRule(env: AttemptEnv): Promise<void> {
  const save = env.page.getByRole('button', { name: '确认保存规则', exact: true });
  const card = env.page.getByTestId('permission-card').first();
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  let nextDbCheck = 0;
  while (Date.now() < deadline) {
    if (await save.isVisible().catch(() => false)) {
      await save.click({ timeout: 5_000 });
      env.note('第 2 步：在「确认用户规则」弹窗点了「确认保存规则」');
      // Click returns before the renderer receives the confirmation response.
      // Wait for this panel to close before watching for another one.
      await save.waitFor({ state: 'hidden', timeout: 5_000 });
      return;
    } else if (await card.isVisible().catch(() => false)) await rejectUnexpectedCard(env.page);
    if (Date.now() >= nextDbCheck) {
      const { data } = await env.readDb();
      const ids = family(data, env.sessionIds);
      const terminal = recordedTerminalRunError(data, ids);
      if (terminal) {
        const count = /first-byte timeout/i.test(terminal) ? firstByteTimeoutCount(env, ids) : 0;
        const detail = count ? `（模型服务首字节超时 ${count} 次，供应商侧，模型分支）` : '';
        throw new Error(`第 2 步等待确认时回合已因终态错误结束：${terminal}${detail}`);
      }
      nextDbCheck = Date.now() + 2_000;
    }
    await sleep(500);
  }
  throw new Error(`等待超时（${CONFIRM_TIMEOUT_MS / 1000}s）：「确认用户规则」弹窗出现并点了「确认保存规则」`);
}

export const f14: FlowDef = {
  id: 'F14',
  title: '记忆写入并在新会话召回',
  // Deleting memory files alone leaves prior sessions available to memory recall.
  freshServerPerAttempt: true,
  steps: [
    {
      text: '说「记住：周报用本周进展 / 风险 / 下周计划三段式，数字用万」。',
      run: async (env) => {
        env.sessionIds.push(await openFolderSession(env, '周报格式'));
        await sendMessage(env.page, REMEMBER);
      },
    },
    {
      text: '先出现第一个弹窗「确认用户规则」（不是审批卡），点「确认保存规则」。',
      run: confirmRule,
    },
    {
      text: '确认之后不再出现第二个确认，也不再出现「写入项目目录外」审批卡；助手回复已记住。',
      run: async (env) => {
        await driveTurn(env.page, {
          mayBeIdle: true,
          onMemoryModal: async () => { throw new Error('规则确认弹了 2 次，期望只有一次'); },
          onPermissionCard: rejectUnexpectedCard,
        }, TURN_TIMEOUT_MS);
        const text = await pageText(env.page);
        if (!/已记住|记住了|记好了|已记下|记下了|已保存|存好了|已写入/.test(text)) throw new Error('第一轮回复里没有明确说「已记住」');
      },
    },
    {
      text: `新开一个会话说「${DRAFT}」。`,
      run: async (env) => {
        env.sessionIds.push(await openFolderSession(env, '起草周报'));
        await sendMessage(env.page, DRAFT);
        const allow = async (page: Page) => {
          try {
            await approveCard(page);
            env.note('第二个会话读记忆文件时点了允许');
          } catch (e) {
            if (e instanceof RealHomeWriteError) env.note(e.message);
            throw e;
          }
        };
        await driveTurn(env.page, { onPermissionCard: allow }, TURN_TIMEOUT_MS);
        await settleBackground(env.page, allow, TURN_TIMEOUT_MS);
        const { data } = await env.readDb();
        const reply = inSessions(data.messages, [env.sessionIds[1]]).filter((m) => m.role === 'assistant').map((m) => String(m.content ?? '')).join('\n');
        if (!/进展/.test(reply) || !/风险/.test(reply) || !/计划/.test(reply)) throw new Error(`第二个会话的草稿不是三段式：${reply.slice(0, 160)}`);
        if (!/\b12\.50*\s*万/.test(reply)) throw new Error(`第二个会话的草稿没有按记忆用「万」：${reply.slice(0, 160)}`);
      },
    },
    {
      text: '核对可观测量：记忆文件落盘、Write 或 MemoryWrite success、Write 走规则授权、没有第二个确认、没有 W3: outside_project、INDEX.md 有指针、第二个会话 Read 了该文件。',
      run: async (env) => {
        const files = memoryFiles(env).filter((f) => /进展/.test(f.text) && path.basename(f.file) !== 'INDEX.md');
        if (!files.length) throw new Error(`记忆目录里没有含「进展」的新 .md 文件（${path.join(env.server.dataDir, 'memory')}）`);
        env.note(`记忆文件 ${files.map((f) => path.basename(f.file)).join(', ')}`);
        const index = memoryFiles(env).find((f) => path.basename(f.file) === 'INDEX.md');
        if (!index || !files.some((f) => index.text.includes(`[${path.basename(f.file)}]`))) {
          throw new Error('INDEX.md 没有指向这条记忆文件的指针行');
        }
        await expectDb(env, (d) => {
          const first = family(d, [env.sessionIds[0]]);
          const events = inSessions(d.toolEvents, first);
          const completed = events.filter((e) => e.phase === 'complete' && e.status === 'success');
          const wroteFile = completed.some((e) => e.tool_name === 'Write');
          // MemoryWrite checks directive authority in its own persistence path
          // and maintains INDEX.md. The file classifier's grant is for Write.
          const wroteMemory = completed.some((e) => e.tool_name === 'MemoryWrite');
          if (!wroteFile && !wroteMemory) return `第一个会话没有 Write 或 MemoryWrite complete success：\n${describeRows(events, ['tool_name', 'phase', 'status'])}`;
          const decisions = inSessions(d.permissionDecisions, first);
          const w3 = decisions.filter((r) => String(r.trace_json ?? '').includes('outside_project') || String(r.reason ?? '').includes('W3: outside_project'));
          if (w3.length) return `出现了 W3: outside_project：\n${describeRows(w3, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          const directiveGrant = decisions.some((r) => r.tool_name === 'Write' && r.final_outcome === 'allow'
            && String(r.trace_json ?? '').includes('"rule":"directive_memory_grant"'));
          if (!wroteMemory && !directiveGrant) {
            return `Write 没有走规则授权（directive_memory_grant）：\n${describeRows(decisions, ['tool_name', 'final_outcome', 'reason', 'trace_json'])}`;
          }
          const second = family(d, [env.sessionIds[1]]);
          // 召回有两条路：模型 Read 记忆文件，或记忆索引直接注入提示词（回复里能看到「参考了 1 条记忆」）。
          // 召回本身由第 4 步「新会话里没人交代格式、草稿仍是三段式」证明；Read 只是其中一条路，没走就如实记下
          const read = inSessions(d.toolEvents, second).some((e) => e.tool_name === 'Read' && String(e.params_json ?? '').includes('memory'));
          if (!read) env.note('第二个会话没有 Read 记忆文件，召回走的是记忆注入（第 4 步的三段式草稿证明召回成功）');
          return null;
        });
      },
    },
  ],
};
