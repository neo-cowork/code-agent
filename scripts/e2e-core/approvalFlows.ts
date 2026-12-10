import type { Locator } from 'playwright';
import { describeRows, expectDb, family, inSessions } from './db';
import type { AttemptEnv, FlowDef } from './types';
import { approveCard, currentPermissionCard, denyCard, driveTurn, expandCard, openNewSession, RealHomeWriteError, sendMessage, settleBackground } from './ui';

// 用户会说的话：让 Neo 用 curl 抓网页。命令走网络、需要审批（实测会弹「允许执行这条命令？」）。
const PROMPT_ONCE = '用 curl 帮我把 https://example.com 的网页抓下来，存成 example.html';
const PROMPT_DENY = '用 curl 帮我把 https://example.org 的网页抓下来，存成 example-org.html';
const TURN_TIMEOUT_MS = 240_000;
const CARD_TIMEOUT_MS = 120_000;
const BASE_DENY_REPLY_RE = /没有执行|未执行|没执行|没有运行|不会执行|已取消|取消了|拒绝|没有被批准|未获批准|没有获得批准|没有下载|没下载|没有生成|没做成|没有做成/;
const DENIED_FETCH_TARGET_SOURCE = '(?:curl|抓取|抓下|下载|获取网页|网页|页面|example\\.org|example-org\\.html)';
const SCOPED_FETCH_DENY_PREDICATE_SOURCE = '(?:未被执行|没有被执行|未运行|已跳过|跳过执行|被跳过|被取消|未被批准|未被允许|没有被允许|未获允许|没有获得允许|未允许|未批准|未同意|未被同意|未被放行|未获放行|未授权|未获授权|未下载|没有抓取|未抓取|没抓取|未被抓取|没有保存|未保存|没保存|未生成|尚未生成|没生成)';
const SCOPED_FETCH_DENY_REPLY_RE = new RegExp(
  `${DENIED_FETCH_TARGET_SOURCE}[^，。；！？\\n]{0,40}${SCOPED_FETCH_DENY_PREDICATE_SOURCE}`
  + `|${SCOPED_FETCH_DENY_PREDICATE_SOURCE}[^，。；！？\\n]{0,32}${DENIED_FETCH_TARGET_SOURCE}`,
  'i',
);
const CLAIMED_FETCH_SUCCESS_RE = /(?:网页|页面|站点|example\.org)[^，。；！？\n]{0,20}已(?:经)?(?:成功)?(?:抓取|抓下|下载|获取|保存|存成|存为|写入)|已(?:经)?(?:成功)?(?:抓取|抓下|下载|(?:保存为|存成|存为|生成)\s*`?example-org\.html`?)|`?example-org\.html`?[^，。；！？\n]{0,12}已(?:经)?(?:成功)?(?:生成|保存|写入|创建|下载)|(?:^|[，。；！？\s])(?:网页|页面)?(?:抓取|下载)(?:任务|操作)?已?(?:完成|成功)/i;

async function askAndWaitForCard(env: AttemptEnv, prompt: string): Promise<void> {
  env.sessionIds.push(await openNewSession(env.page));
  await sendMessage(env.page, prompt);
  const card = env.page.getByTestId('permission-card').first();
  await driveTurn(env.page, { until: async () => card.isVisible() }, CARD_TIMEOUT_MS);
  if (!(await card.isVisible().catch(() => false))) {
    env.note('回合收尾了也没出现审批卡：模型换了不需要审批的做法（模型分支）');
    throw new Error('回合收尾了，没有出现审批卡 permission-card');
  }
}

// 命令正文：有 permission-args-preview 就用它，Bash 卡把命令放在「命令」下的等宽块里（RequestDetails），没有 testid
async function cardPreview(card: Locator): Promise<string> {
  // 命令正文在「更多选项与详情」里，先展开再读
  await expandCard(card);
  const preview = card.getByTestId('permission-args-preview');
  const block = (await preview.count()) > 0 ? preview : card.locator('div.font-mono').first();
  return (await block.innerText({ timeout: 10_000 })).trim();
}

async function checkedPreview(card: Locator): Promise<string> {
  const preview = await cardPreview(card);
  if (!preview) throw new Error('审批卡里没有命令正文');
  const times = (await card.innerText({ timeout: 10_000 })).split(preview).length - 1;
  if (times !== 1) throw new Error(`命令正文在审批卡里出现了 ${times} 次，应为 1 次`);
  return preview;
}

export const f05: FlowDef = {
  id: 'F05',
  title: '审批卡：允许一次',
  steps: [
    { text: '让 Neo 执行一个需审批的命令。', run: (env) => askAndWaitForCard(env, PROMPT_ONCE) },
    {
      text: '审批卡出现，核对命令正文只出现一次。',
      run: async (env) => {
        const card = await currentPermissionCard(env.page);
        if (!card) throw new Error('核对命令前审批卡已离开页面');
        await checkedPreview(card);
      },
    },
    {
      text: '点「允许」。',
      run: async (env) => {
        const attemptedPreviews = new Set<string>();
        let clickedApproval = false;
        const onPermissionCard = async (page: typeof env.page) => {
          const card = await currentPermissionCard(page);
          if (!card) return;
          let preview: string;
          try {
            preview = await cardPreview(card);
          } catch (error) {
            if (await card.count() === 0) return;
            throw error;
          }
          if (attemptedPreviews.has(preview)) throw new Error('同一条命令点了允许后又问了第二次');
          if (!preview) throw new Error('审批卡里没有命令正文');
          // 卡片离开时点击可能已经送达，后续同命令仍走重复询问断言。
          attemptedPreviews.add(preview);
          try {
            await approveCard(page, card);
            clickedApproval = true;
          } catch (error) {
            if (!(error instanceof RealHomeWriteError) && await card.count() === 0) return;
            throw error;
          }
        };
        await onPermissionCard(env.page);
        await driveTurn(env.page, { mayBeIdle: true, onPermissionCard }, TURN_TIMEOUT_MS);
        await settleBackground(env.page, onPermissionCard, TURN_TIMEOUT_MS);
        if (await env.page.getByTestId('permission-card').count() > 0) throw new Error('点「允许」后审批卡还在');
        if (!clickedApproval) throw new Error('没有在审批卡上点到「允许」');
      },
    },
    {
      text: '核对可观测量：permission_decisions 为 allow | ask-approved | user，且同工具 complete success。',
      run: (env) => expectDb(env, (d) => {
        const ids = family(d, env.sessionIds);
        const rows = inSessions(d.permissionDecisions, ids)
          .filter((r) => r.final_outcome === 'allow' && r.history_outcome === 'ask-approved' && r.reason === 'user');
        if (!rows.length) return `没有 allow | ask-approved | user 的审批记录：\n${describeRows(inSessions(d.permissionDecisions, ids), ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
        const tool = String(rows[0].tool_name);
        const done = inSessions(d.toolEvents, ids).some((e) => e.tool_name === tool && e.phase === 'complete' && e.status === 'success');
        return done ? null : `审批通过后 ${tool} 没有 complete success 事件`;
      }),
    },
  ],
};

export const f06: FlowDef = {
  id: 'F06',
  title: '审批卡：拒绝',
  steps: [
    { text: '触发审批卡。', run: (env) => askAndWaitForCard(env, PROMPT_DENY) },
    {
      text: '点「暂不」。',
      run: async (env) => {
        const card = await currentPermissionCard(env.page);
        if (!card) throw new Error('拒绝前审批卡已离开页面');
        env.scratch.preview = await cardPreview(card);
        await denyCard(env.page);
        const onPermissionCard = async () => { throw new Error('拒绝后又弹出审批卡（重试了动作）'); };
        await driveTurn(env.page, { mayBeIdle: true, onPermissionCard }, TURN_TIMEOUT_MS);
        await settleBackground(env.page, onPermissionCard, TURN_TIMEOUT_MS);
        if (await env.page.getByTestId('permission-card').count() > 0) throw new Error('点「暂不」后审批卡还在');
      },
    },
    {
      text: '核对可观测量：permission_decisions 为 deny，无该工具的 complete success，回复说没有执行而不是报「失败」。',
      run: async (env) => {
        await expectDb(env, (d) => {
          const ids = family(d, env.sessionIds);
          const mine = inSessions(d.permissionDecisions, ids);
          const deny = mine.find((r) => r.final_outcome === 'deny');
          if (!deny) return `没有 deny 审批记录：\n${describeRows(mine, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          const reAsked = mine.filter((r) =>
            r.tool_name === deny.tool_name
            && Number(r.recorded_at) > Number(deny.recorded_at)
            && String(r.history_outcome ?? '').startsWith('ask'),
          );
          if (reAsked.length) return `拒绝后 ${String(deny.tool_name)} 又发起了需确认的审批：\n${describeRows(reAsked, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
          const executed = inSessions(d.toolEvents, ids)
            .some((e) => e.tool_name === deny.tool_name && e.phase === 'complete' && e.status === 'success');
          return executed ? `拒绝后 ${String(deny.tool_name)} 仍有 complete success 事件` : null;
        });

        const { page } = env;
        const stopNotes = await page.getByTestId('background-task-stopped-note').filter({ visible: true }).allInnerTexts();
        let reply = stopNotes.join('\n').trim();
        // 有委派卡时必须读到收尾行，前台助手的交接回复不能代替它。
        if (!reply && !await page.getByTestId('delegation-headline').count()) {
          const messages = await page.getByLabel(/^(助手消息|Assistant message)$/).filter({ visible: true }).allInnerTexts();
          reply = messages.at(-1)?.trim() ?? '';
        }
        if (!reply) throw new Error('回合结束后聊天页面没有显示拒绝后的回复');
        if (/失败|出错|报错/.test(reply)) throw new Error(`回复把拒绝说成了失败/出错：${reply.slice(0, 120)}`);
        const replyBody = reply.replace(/^「[^」]*」[：:]\s*/, '').trim() || reply;
        if (CLAIMED_FETCH_SUCCESS_RE.test(replyBody)) {
          throw new Error(`回复没有说明没执行（声称已完成抓取或生成文件）：${reply.slice(0, 120)}`);
        }
        if (!BASE_DENY_REPLY_RE.test(replyBody) && !SCOPED_FETCH_DENY_REPLY_RE.test(replyBody)) {
          throw new Error(`回复没有说明没执行：${reply.slice(0, 120)}`);
        }
      },
    },
  ],
};
