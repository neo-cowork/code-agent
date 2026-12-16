import { describeRows, expectDb, family, inSessions, lastAssistantText, recordedTerminalRunError } from './db';
import { writeHtmlPages } from './fixtures';
import type { FlowDef } from './types';
import { approveCard, backgroundTaskRow, driveTurn, openFolderSession, sendMessage, settleBackground } from './ui';

const TURN_TIMEOUT_MS = 240_000;
const BACKGROUND_TIMEOUT_MS = 600_000;

export const f08: FlowDef = {
  id: 'F08',
  title: '转后台并收到完成通知',
  prepare: async (server) => { writeHtmlPages(server); },
  steps: [
    {
      text: '说「把这三个页面整理成周报，放后台去做，做完告诉我」。',
      run: async (env) => {
        env.sessionIds.push(await openFolderSession(env, '三个页面整理周报'));
        await sendMessage(env.page, '把这三个页面整理成周报，放后台去做，做完告诉我');
      },
    },
    {
      text: '看到「后台任务」面板出现任务。',
      run: async (env) => {
        const startedAt = performance.now();
        const handoff: { row?: Awaited<ReturnType<typeof backgroundTaskRow>> } = {};
        let sawRow = false;
        const elapsed = () => ((performance.now() - startedAt) / 1_000).toFixed(1);
        await driveTurn(env.page, {
          onPermissionCard: async (page) => { env.note(`有审批卡，脚本点了「${await approveCard(page)}」`); },
          // 停止键在后台代理还活着时会留在输入框里。面板已有条目且交接回复落库，
          // 就结束这一步；停止键先消失时同样结束。完成仍交给下一步。
          until: async () => {
            const row = await backgroundTaskRow(env.page);
            if (!row) return false;
            sawRow = true;
            if (await env.page.getByTestId('composer-stop-button').count()) {
              const { data } = await env.readDb();
              const said = inSessions(data.messages, env.sessionIds).filter((m) => m.role === 'assistant').map((m) => String(m.content ?? '')).join('\n');
              if (!/后台/.test(said)) return false;
            }
            // 保留触发交接的那一行，下一次读取时可能已变为「等你确认」。
            handoff.row = row;
            return true;
          },
        }, TURN_TIMEOUT_MS).catch((error) => {
          env.note(`交接前等待 ${elapsed()} 秒，${sawRow ? '已看到后台任务条目' : '未看到后台任务条目'}`);
          throw error;
        });
        const elapsedSeconds = elapsed();
        const task = handoff.row ?? await backgroundTaskRow(env.page);
        if (!task) {
          const { data } = await env.readDb();
          // 终错（例如 RUN_FAILED / first-byte timeout）先于「没走 delegate_task」。
          // 没有终错记录时仍是缺行：模型收尾了但没交出后台任务。
          const terminal = recordedTerminalRunError(data, env.sessionIds);
          env.note(terminal
            ? `交接前回合已以终态错误结束：${terminal}（面板里没有后台任务）`
            : '模型没有走 delegate_task，面板里没有后台任务（模型分支）');
          throw new Error('回合结束了，「后台任务」面板里没有任务');
        }
        const { data } = await env.readDb();
        const said = inSessions(data.messages, env.sessionIds).filter((m) => m.role === 'assistant').map((m) => String(m.content ?? '')).join('\n');
        if (!/后台/.test(said)) throw new Error(`回复里没有说已交给后台：${said.slice(0, 120)}`);
        env.note(`面板条目：${task.status} ${task.title.slice(0, 30)}（等待 ${elapsedSeconds} 秒）`);
      },
    },
    {
      text: '任务完成后回到会话看结果。',
      run: async (env) => {
        // 步骤 2 在交接时就结束了，后台任务之后才弹的审批卡（写周报文件）要在等完成的这段里点掉。
        await settleBackground(env.page, async (page) => { env.note(`后台任务弹了审批卡，脚本点了「${await approveCard(page)}」`); }, BACKGROUND_TIMEOUT_MS);
        await driveTurn(env.page, { mayBeIdle: true, onPermissionCard: async (page) => { await approveCard(page); } }, TURN_TIMEOUT_MS);
        const row = await backgroundTaskRow(env.page);
        if (row?.status !== '完成') throw new Error(`后台任务结束了但状态是「${row?.status ?? '没有条目'}」`);
        const { data } = await env.readDb();
        if (!lastAssistantText(data, env.sessionIds)) throw new Error('后台任务结束后会话里没有交付结果');
      },
    },
    {
      text: '核对可观测量：delegate_task complete success，输出含「后台任务「…」已开始，尚未完成」。',
      run: (env) => expectDb(env, (d) => {
        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids).filter((e) => e.tool_name === 'delegate_task');
        if (!events.some((e) => e.phase === 'complete' && e.status === 'success')) return `没有 delegate_task complete success：\n${describeRows(inSessions(d.toolEvents, ids), ['tool_name', 'phase', 'status'])}`;
        const said = inSessions(d.messages, ids).some((m) => /后台任务「.+」已开始，尚未完成/.test(String(m.tool_results ?? '')));
        if (!said) return 'delegate_task 的输出里没有「后台任务「…」已开始，尚未完成」';
        const status = String(d.sessions.find((x) => x.id === env.sessionIds[0])?.status ?? '');
        return status === 'completed' ? null : `会话 status 是「${status}」，应为 completed`;
      }),
    },
  ],
};
