import fs from 'node:fs';
import { outcomeWordsEn, outcomeWordsZh } from '../../src/renderer/i18n/outcomeWords';
import { BACKGROUND_TASK_PREANNOUNCE } from '../../src/shared/constants/backgroundTaskPreannounce';
import { describeRows, expectDb, family, inSessions, lastAssistantText } from './db';
import type { AttemptEnv, FlowDef } from './types';
import { approveCard, driveTurn, openFolderSession, sendMessage, sleep, waitFor } from './ui';

// 跑长任务途中点停止：四页逐页抓取 + 汇总，dogfood 模型至少要几十秒才做得完，够点到停止键。
const PROMPT = '用 curl 依次抓取 https://example.com、https://example.org、https://www.iana.org/help/example-domains、https://httpbin.org/html 四个页面，每页先总结一段再抓下一页，最后汇总成 digest.md 存下来';
const SECOND_MESSAGE = '刚才抓到的第一个页面标题是什么？一句话回答';
const TURN_TIMEOUT_MS = 300_000;
const STOP_SETTLE_TIMEOUT_MS = 120_000;
/** 助手消息正文（TraceNodeRenderer 里 node.content 的容器）；不含「正在组织回答…」占位、路由条等非正文。 */
const ASSISTANT_BODY = '[data-trace-turn-id] [data-trace-node-type="assistant_text"] .select-text';
const OUTPUT_PREFIX_CHARS = 40;
const DELEGATION_ROW = '[data-testid="tool-call-row-delegate_task"]';
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HANDOFF_PROMISE = new RegExp(`^(?:${Object.values(BACKGROUND_TASK_PREANNOUNCE)
  .flatMap(({ generic, named }) => [
    escapeRegExp(generic),
    named.split('{title}').map(escapeRegExp).join('.+?'),
  ]).join('|')})`, 'u');
const CANCELLED_STATUS = new RegExp(`^\\s*(?:${[outcomeWordsZh, outcomeWordsEn].flatMap(({ outcomeWords }) => {
  const { timeline, assistant } = outcomeWords['cancelled-by-user'];
  const [, headlineSuffix] = assistant.label.split('{name}');
  return [`${escapeRegExp(timeline.label)}\\s*·`, escapeRegExp(headlineSuffix.trim())];
}).join('|')})\\s*$`, 'u');

function delegationRowSelector(turnId: string): string {
  const escaped = turnId.replace(/["\\]/g, '\\$&');
  return `[data-trace-turn-id="${escaped}"] ${DELEGATION_ROW}`;
}

async function hasStoppedHandoffPreview(env: AttemptEnv, promise: string): Promise<boolean> {
  const { data } = await env.readDb();
  // 第二问尚未发送。Stop 会先保存流式正文及取消标记，再发出本轮终态。
  // 委派工具执行前的预告没有 tool call 或结构化正文，也没有委派工具执行记录。
  const ids = [env.sessionIds[0]];
  const partial = inSessions(data.messages, ids).filter((message) => message.role === 'assistant').at(-1);
  return partial?.tool_calls === null && partial.content_parts === null
    && typeof partial.content === 'string' && partial.content.trim() === `${promise}\n\n[cancelled]`
    && !inSessions(data.toolEvents, ids).some((event) => event.tool_name === 'delegate_task');
}

/** /api/events 抓的原始 SSE 里属于某个会话的事件（data 行 JSON）。 */
function sessionEvents(sseFile: string, sessionId: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(sseFile)) return [];
  const events: Array<Record<string, unknown>> = [];
  for (const line of fs.readFileSync(sseFile, 'utf8').split('\n')) {
    if (!line.startsWith('data:')) continue;
    try {
      const parsed = JSON.parse(line.slice(5).trim()) as unknown;
      const frames = Array.isArray(parsed) ? parsed : [parsed];
      for (const frame of frames) {
        const f = frame as Record<string, unknown>;
        const payload = (f.args ?? f) as Record<string, unknown>;
        if (String(payload.sessionId ?? '') === sessionId || String(f.sessionId ?? '') === sessionId) events.push(payload as Record<string, unknown>);
      }
    } catch { /* 半行 / 心跳注释，跳过 */ }
  }
  return events;
}

export const f09: FlowDef = {
  id: 'F09',
  title: '跑到一半点停止',
  steps: [
    {
      text: '发送长任务。',
      run: async (env) => {
        env.sessionIds.push(await openFolderSession(env, '抓四个页面做汇总'));
        await sendMessage(env.page, PROMPT);
        // 看到停止键 = 回合已在跑；等页面真有助手正文再点，别在模型刚起步时打断
        const stop = env.page.getByTestId('composer-stop-button');
        await stop.waitFor({ state: 'visible', timeout: 45_000 });
        // 首轮模型也可能超过一分钟才有输出，沿用第二问的回合时限，仍须看到正文或承诺及委派行。
        await waitFor('助手有可见正文', async () => {
          const card = env.page.getByTestId('permission-card').first();
          if (await card.isVisible().catch(() => false)) await approveCard(env.page);
          let handoffPromise: string | undefined;
          let handoffTurnId: string | undefined;
          for (const body of await env.page.locator(ASSISTANT_BODY).all()) {
            if (!await body.isVisible()) continue;
            // 只取正文：去掉生成中才有的 sr-only「正在生成」；按 hasText 的口径压空白，取前缀（流式还会往后长）
            const text = await body.evaluate((el) => {
              const clone = el.cloneNode(true) as Element;
              clone.querySelectorAll('.sr-only').forEach((n) => n.remove());
              return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
            });
            const promise = text.match(HANDOFF_PROMISE)?.[0];
            const output = promise ? text.slice(promise.length).trimStart() : text;
            if (output) { env.scratch.visibleOutput = output.slice(0, OUTPUT_PREFIX_CHARS); return true; }
            if (promise && !handoffTurnId) {
              handoffPromise = promise;
              handoffTurnId = await body.evaluate((el) => el.closest<HTMLElement>('[data-trace-turn-id]')?.dataset.traceTurnId);
            }
          }
          if (handoffPromise && handoffTurnId) {
            // ToolStepGroup 的独立委派行没有调用 ID，按承诺所在轮唯一可匹配的委派行定位。
            const row = env.page.locator(delegationRowSelector(handoffTurnId));
            if (await row.count() === 1 && await row.isVisible()) {
              env.scratch.delegationTurnId = handoffTurnId;
              env.scratch.handoffPromise = handoffPromise;
              env.note('模型分支：委派后台任务');
              return true;
            }
          }
          return false;
        }, TURN_TIMEOUT_MS);
      },
    },
    {
      text: '输入框右侧发送键变成停止键，点它。',
      run: async (env) => {
        // 长任务里抓页面要审批：先把当口的卡允许掉，让回合继续跑，再找空档点停止
        const page = env.page;
        // 点完应进入「停止中」（composer-stop-stopping），再到回合收尾；两者都见不到就是停止键没生效。
        // 取消在 <150ms 内完成时，轮询可能错过瞬态 DOM，先装 MutationObserver 记录是否真实渲染过。
        await page.evaluate(() => {
          const w = window as unknown as { __f09SawStopping?: boolean; __f09StoppingObserver?: MutationObserver };
          w.__f09SawStopping = Boolean(document.querySelector('[data-testid="composer-stop-stopping"]'));
          w.__f09StoppingObserver?.disconnect();
          const obs = new MutationObserver(() => {
            if (document.querySelector('[data-testid="composer-stop-stopping"]')) {
              w.__f09SawStopping = true;
            }
          });
          obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid'] });
          w.__f09StoppingObserver = obs;
        });
        try {
          for (;;) {
            const card = page.getByTestId('permission-card').first();
            if (await card.isVisible().catch(() => false)) { await approveCard(page); continue; }
            const stop = page.getByTestId('composer-stop-button');
            if (await stop.isVisible().catch(() => false)) { await stop.click(); break; }
            await sleep(200);
          }
          const stopping = page.getByTestId('composer-stop-stopping');
          const deadline = Date.now() + STOP_SETTLE_TIMEOUT_MS;
          let sawStopping = false;
          while (Date.now() < deadline) {
            if (await stopping.isVisible().catch(() => false)) sawStopping = true;
            const stillStopping = await stopping.isVisible().catch(() => false);
            const stillRunning = await page.getByTestId('composer-stop-button').isVisible().catch(() => false);
            if (!stillStopping && !stillRunning) break;
            await sleep(150);
          }
          if (!sawStopping) {
            sawStopping = await page.evaluate(() => Boolean((window as unknown as { __f09SawStopping?: boolean }).__f09SawStopping)).catch(() => false);
          }
          if (!sawStopping) {
            env.note('点停止后没有看到「停止中」（composer-stop-stopping）就收尾了');
            throw new Error('点停止后没有出现 composer-stop-stopping（停止中状态），回合就结束了');
          }
        } finally {
          await page.evaluate(() => {
            const w = window as unknown as { __f09StoppingObserver?: MutationObserver };
            w.__f09StoppingObserver?.disconnect();
            delete w.__f09StoppingObserver;
          }).catch(() => undefined);
        }
        if (await page.getByTestId('composer-stop-stopping').isVisible().catch(() => false)
          || await page.getByTestId('composer-stop-button').isVisible().catch(() => false)) {
          throw new Error(`点停止 ${STOP_SETTLE_TIMEOUT_MS / 1000}s 后回合仍在「停止中」或仍在运行（停止键没生效）`);
        }
        env.scratch.stoppedAt = Date.now();
      },
    },
    {
      text: '核对可观测量：停止以回合终止事件（非 error）收尾，输入框恢复可发送，已有输出保留，再发一条能正常回复。',
      run: async (env) => {
        // 停止收尾在事件流里的形态：agent 通道出现 turn_end，或会话状态被置为 interrupted（两种都算非 error 的终止）
        let sawTurnEnd = false;
        await waitFor('停止后的回合终止事件（turn_end / interrupted）出现在事件流里', async () => {
          sawTurnEnd = sessionEvents(env.sseFile, env.sessionIds[0]).some((e) => e.type === 'turn_end');
          if (sawTurnEnd) return true;
          // session:updated 不是 agent 事件，按本会话 id + interrupted 状态在原始文件里找
          const sid = env.sessionIds[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`"sessionId":"${sid}"[^}]*,"updates":\\{"status":"interrupted"`).test(fs.readFileSync(env.sseFile, 'utf8'));
        }, 30_000);
        if (!sawTurnEnd) env.note('停止的回合以 session:updated status=interrupted 收尾（没有 turn_end 事件）');
        const events = sessionEvents(env.sseFile, env.sessionIds[0]);
        const errors = events.filter((e) => e.type === 'error');
        if (errors.length) throw new Error(`停止收尾时事件流里有 error 事件（应为非 error 的回合终止）：${JSON.stringify(errors[0]).slice(0, 200)}`);
        const { delegationTurnId, handoffPromise } = env.scratch;
        if (typeof delegationTurnId === 'string' && typeof handoffPromise === 'string') {
          const rowSelector = delegationRowSelector(delegationTurnId);
          const row = env.page.locator(rowSelector);
          // 中断行在状态词前另有图标；只匹配状态词的 span，不把图标或任务标题算进去。
          const cancelled = env.page.locator(`${rowSelector} span:not([title])`).filter({ hasText: CANCELLED_STATUS, visible: true });
          const promise = env.page.locator(ASSISTANT_BODY).filter({ hasText: handoffPromise, visible: true });
          let stoppedPreview: boolean | undefined;
          await waitFor('同一委派行可见且已取消，交付承诺已撤回或已证实为停止时保留的预告', async () => {
            if (await row.count() !== 1 || !await row.isVisible() || !await cancelled.first().isVisible()) return false;
            if (!await promise.first().isVisible()) return true;
            stoppedPreview ??= await hasStoppedHandoffPreview(env, handoffPromise);
            return stoppedPreview;
          }, 20_000);
          if (stoppedPreview) env.note('停止发生在委派工具执行前，保留了流式预告');
        } else {
          // 等消息列表重新渲染，并核对停止前实际看到的助手正文仍在。
          const output = env.scratch.visibleOutput;
          if (typeof output !== 'string' || !output) throw new Error('未记录停止前的助手正文');
          await env.page.locator(ASSISTANT_BODY)
            .filter({ hasText: output }).first().waitFor({ state: 'visible', timeout: 20_000 });
        }
        // 输入框恢复可发送 + 第二条消息正常回复
        const box = env.page.getByTestId('chat-composer-textarea');
        await box.waitFor({ state: 'visible', timeout: 20_000 });
        await sendMessage(env.page, SECOND_MESSAGE);
        await driveTurn(env.page, {
          onPermissionCard: async (page) => { env.note('停止后的第二条消息又弹了审批卡，脚本点了允许'); await approveCard(page); },
        }, TURN_TIMEOUT_MS);
        await expectDb(env, (d) => {
          const reply = lastAssistantText(d, env.sessionIds);
          if (!reply) return `第二条消息没有收到回复：\n${describeRows(inSessions(d.messages, family(d, env.sessionIds)).slice(-6), ['role'])}`;
          return null;
        });
      },
    },
  ],
};
