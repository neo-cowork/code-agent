import { describeRows, expectDb, family, inSessions, recordedTerminalRunError } from './db';
import type { AttemptEnv, FlowDef } from './types';
import { approveCard, driveTurn, openNewSession, sendMessage } from './ui';

// 同类工具连发两次：同一条任务里两次 curl，都点「允许」。「允许」对命令只管这一条（同前缀的命令可由
// exec-policy 记住），不得铸出放行整个 Bash 的任务授权（permission_decisions 里不许出现 tool_grant:）。
// 提示词两处教训：加了「不要转后台」模型反而先来确认（f07t1 两轮「要我开始吗？」）；
// 不加则偶发 delegate_task 转后台（run5-a3）。折中：只叮嘱直接开始。
const PROMPT = '用两条单独的 curl 命令分别抓取网页：第一条抓 https://example.com 存成 a.html，第二条抓 https://example.org 存成 b.html，完成后各用一句话说明页面讲了什么。不用先确认，现在就开始。';
const TURN_TIMEOUT_MS = 300_000;
const CARD_TIMEOUT_MS = 120_000;

async function noteMissingCard(env: AttemptEnv): Promise<boolean> {
  const snapshot = await env.readDb().catch(() => null);
  if (!snapshot) {
    env.note('读取审批诊断快照失败');
    return true;
  }
  const { data } = snapshot;
  const ids = family(data, env.sessionIds);
  const terminal = recordedTerminalRunError(data, ids);
  if (terminal) {
    env.note(`等待审批卡时回合已以终态错误结束：${terminal}`);
    return true;
  }

  // neo-realrun 按 recorded_at、id 排序。后台可能沿用前台会话，也可能写入子会话。
  const events = inSessions(data.toolEvents, ids);
  const handoff = events.findIndex((e) =>
    e.tool_name === 'delegate_task' && e.phase === 'complete' && e.status === 'success');
  if (handoff < 0) return false;

  const tools = events.slice(handoff + 1).map((e) =>
    [e.tool_name, e.phase, e.status].filter(Boolean).join(' '));
  env.note(`delegate_task 已转交后台，${tools.length
    ? `交接后工具事件：${tools.join('、')}`
    : '等待窗口内后台没有调用工具（疑似模型响应停滞）'}`);
  return true;
}

async function waitFirstCard(env: AttemptEnv): Promise<void> {
  const card = env.page.getByTestId('permission-card').first();
  try {
    await driveTurn(env.page, { until: async () => card.isVisible() }, CARD_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('等待回合收尾超时')) await noteMissingCard(env);
    throw error;
  }
  if (!(await card.isVisible().catch(() => false))) {
    const diagnosed = await noteMissingCard(env);
    throw new Error(`回合收尾了，没有出现审批卡 permission-card${diagnosed ? '' : '（模型没走需要审批的做法，模型分支）'}`);
  }
}

export const f07: FlowDef = {
  id: 'F07',
  title: '审批卡：允许命令不放行整类工具',
  steps: [
    { text: '触发审批卡。', run: async (env) => {
      env.sessionIds.push(await openNewSession(env.page));
      await sendMessage(env.page, PROMPT);
      await waitFirstCard(env);
    } },
    {
      text: '点「允许」。',
      run: async (env) => {
        await approveCard(env.page);
        env.scratch.approvedAt = Date.now();
      },
    },
    {
      text: '任务继续，再弹卡照常点「允许」。',
      run: async (env) => {
        await driveTurn(env.page, { onPermissionCard: async (page) => { await approveCard(page); } }, TURN_TIMEOUT_MS);
      },
    },
    {
      text: '核对可观测量：permission_decisions 首行 ask-approved，没有任何 Bash 靠工具授权（tool_grant）放行。',
      run: async (env) => {
        const { data } = await env.readDb();
        const ids = family(data, env.sessionIds);
        const events = inSessions(data.toolEvents, ids);
        // 两次调用是这条流程的前提：模型只 curl 了一次就没有「后续同类操作」可验，按任务书要求如实失败，不降级成「点过一次」
        const curlCalls = events.filter((e) => {
          if (e.tool_name !== 'Bash' || e.phase !== 'begin' || typeof e.params_json !== 'string') return false;
          try {
            const params = JSON.parse(e.params_json) as { command?: unknown } | null;
            return typeof params?.command === 'string' && params.command.includes('curl');
          } catch {
            return false;
          }
        }).length;
        if (curlCalls < 2) {
          env.note(`模型只发了 ${curlCalls} 次 Bash/curl（要求两条单独的 curl），没有第二次同类调用可验授权范围`);
          throw new Error(`模型没有调用两次同类工具（Bash/curl begin 只有 ${curlCalls} 次），无法验证「允许」的授权范围（模型分支）`);
        }
        await expectDb(env, (d) => {
          const rows = inSessions(d.permissionDecisions, family(d, env.sessionIds))
            .filter((r) => r.tool_name === 'Bash')
            .sort((a, b) => Number(a.recorded_at) - Number(b.recorded_at));
          if (!rows.length) return `没有 Bash 的审批记录：\n${describeRows(inSessions(d.permissionDecisions, ids), ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          // 11-27 nightly 中模型先用 pwd 确认目录，自动放行的探查不属于审批卡。
          const anchor = rows.find((r) => String(r.history_outcome ?? '').startsWith('ask'));
          if (anchor?.history_outcome !== 'ask-approved' || anchor.final_outcome !== 'allow') {
            return `首条 Bash 询问记录缺失或不是 allow | ask-approved：\n${describeRows(rows, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          }
          if (rows.some((r) => r.final_outcome !== 'allow')) {
            return `有 Bash 未放行：\n${describeRows(rows, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          }
          if (rows.some((r) => String(r.reason ?? '').includes('tool_grant:'))) {
            return `点「允许」放行了整类 Bash（tool_grant）：\n${describeRows(rows, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          }
          return null;
        });
      },
    },
  ],
};
