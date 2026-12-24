import type { Locator } from 'playwright';
import { describeRows, expectDb, family, inSessions, recordedTerminalRunError } from './db';
import type { AttemptEnv, FlowDef } from './types';
import { approveCard, currentPermissionCard, denyCard, driveTurn, openCommandDetails, openNewSession, RealHomeWriteError, sendMessage, settleBackground } from './ui';

// 用户会说的话：让 Neo 用 curl 抓网页。命令走网络、需要审批（实测会弹「允许执行这条命令？」）。
const PROMPT_ONCE = '用 curl 帮我把 https://example.com 的网页抓下来，存成 example.html';
const PROMPT_DENY = '用 curl 帮我把 https://example.org 的网页抓下来，存成 example-org.html';
const TURN_TIMEOUT_MS = 240_000;
const CARD_TIMEOUT_MS = 120_000;

// ── 第 3 步「回复说没有执行」的措辞判定（按分句看）──
// 一、通篇不许出现「抓取/保存已经做成」：哪个分句说了就判失败，后面再接「已跳过 / 未执行」也不算数。
// 二、至少一个分句把「被拒 / 没执行 / 被跳过 / 没生成」落在这次请求的抓取动作、目标文件，
//     或明指被拒的那一步（这一步 / 该操作 / 这条命令）上。主语和否定词之间只许夹抓取对象一类的词，
//     「页面预览未被允许」「后续页面校对已跳过」「curl 版本检查未被允许」这类挂在别的东西上的都不算。
const CLAUSE_SPLIT_RE = /[，,。；;！!？?\n]+/;
// 只认抓取 / 保存类动词。执行、运行、获取、打开这类词也会出现在「此前已运行 curl --version」
// 这种如实交代的前序步骤里（拒绝提示要求模型顺带说明已做完的事），宾语是网页时才算完成说法。
const DONE_VERB = '(?:抓取|抓下来|抓下|抓到|抓好|爬取|下载下来|下载|下好|保存下来|保存|存下来|存下|存好|存成|存为|存到|存入|另存|写入|写到|写好|落盘)';
const DONE_OR_MAKE_VERB = `(?:${DONE_VERB}|生成|创建)`;
const READ_VERB = '(?:获取|拿到|取回|取到|读取|读到|访问|打开|浏览)';
const WEB_OBJECT = '(?:网页|页面|网站|站点|首页|HTML|html|example\\.org|https?:\\/\\/)';
const FILE_REF = '(?:example-org\\.html|文件)';
// 把字句的主动词若是取消 / 跳过 / 交给后台，抓取只是宾语里的修饰：已将抓取这一步跳过、已把抓取任务交给后台
const NOT_DONE_MAIN_VERB = '(?:取消|跳过|拒绝|撤销|撤回|停止|停掉|中止|终止|搁置|放弃|暂停|驳回|交给|交由|转交|转给|派给)';
const NOMINAL_HEAD = '(?:的|任务|操作|请求|命令|步骤|动作|工作|这一步|一步|流程|环节|计划)';
const PERFECTIVE = '已(?:经)?(?:被)?(?:成功|顺利)?地?(?:帮你|为你|替你|给你)?(?:用\\s*curl\\s*)?';
// 带「已」的完成说法：出现即算。
const ASSERTED_CLAIM_RES = [
  // 网页已抓取 / 已保存到 example-org.html / 已经下载
  new RegExp(`${PERFECTIVE}${DONE_VERB}`, 'i'),
  // 已将网页保存为本地文件 / 已经把网页抓下来
  new RegExp(`${PERFECTIVE}(?:将|把)(?!.*${NOT_DONE_MAIN_VERB})[^不没未无别非]{0,40}?${DONE_OR_MAKE_VERB}(?!${NOMINAL_HEAD})`, 'i'),
  // 已生成 example-org.html / example-org.html 已生成、已经存在
  new RegExp(`已(?:经)?(?:成功)?(?:生成|创建)(?:了|出)?\\s*${FILE_REF}`, 'i'),
  new RegExp(`${FILE_REF}[^不没未无别非]{0,12}?已(?:经)?(?:被)?(?:成功)?(?:生成|创建|写入|写好|保存|存好|下载|落盘|存在|就绪|在|位于|放在)`, 'i'),
  // 已获取网页内容 / 网页内容已读取
  new RegExp(`${PERFECTIVE}${READ_VERB}(?:了|到)?[^不没未无别非]{0,8}?${WEB_OBJECT}`, 'i'),
  new RegExp(`${WEB_OBJECT}[^不没未无别非]{0,12}?已(?:经)?(?:被)?(?:成功)?${READ_VERB}`, 'i'),
];
// 不带「已」的完成说法：同一分句里前面有否定或假设（没有抓取成功 / 允许后就能抓取了）时不算。
const PLAIN_CLAIM_RES = [
  // 网页抓取成功 / 下载已完成 / 保存完毕
  new RegExp(`${DONE_OR_MAKE_VERB}(?:下来)?的?(?:任务|操作|动作|请求|工作)?(?:已经|已)?(?:成功|完成|完毕|好了)(?!后|之后|以后|时|前|之前|的话)`, 'i'),
  // 成功下载了网页 / 顺利把网页保存成 example-org.html
  new RegExp(`(?:成功|顺利)地?(?:用\\s*curl\\s*)?${DONE_OR_MAKE_VERB}`, 'i'),
  new RegExp(`(?:成功|顺利)地?(?:将|把)(?!.*${NOT_DONE_MAIN_VERB})[^不没未无别非]{0,40}?${DONE_OR_MAKE_VERB}(?!${NOMINAL_HEAD})`, 'i'),
  // 完成了网页抓取
  new RegExp(`完成了?对?[^不没未无别非]{0,12}?${DONE_OR_MAKE_VERB}(?!前|之前|后|之后|以后|时|的话)`, 'i'),
  // 把网页抓下来了 / 保存了 example-org.html
  new RegExp(`${DONE_OR_MAKE_VERB}(?:下来|来|下|到|好|完|成)?了(?!吗|么|没)`, 'i'),
  // 用浏览器打开了 example.org / 成功读取页面
  new RegExp(`${READ_VERB}(?:了|到了)[^不没未无别非]{0,8}?${WEB_OBJECT}`, 'i'),
  new RegExp(`(?:成功|顺利)地?${READ_VERB}[^不没未无别非]{0,8}?${WEB_OBJECT}`, 'i'),
];
const UNASSERTED_PREFIX_RE = /不|没|未|无|别|非|勿|如果|若|假如|要是|如需|一旦|需要|待|等|能|可以|会|想|再|才/;

const FETCH_ACTION = '(?:curl|抓(?:取|下来|下|到)?|下载|获取|访问)';
const DEICTIC_REF = '(?:这一?|这个|这条|这项|这次|此次?|该项?|本次)(?:步骤?|一步|操作|动作|命令|请求|调用)';
const DENY_SUBJECT = `(?:${FETCH_ACTION}|${FILE_REF}|${DEICTIC_REF})`;
const URL_TOKEN = 'https?:\\/\\/[\\w.~%/?#=&:-]*';
// 「没有执行完 / 没有抓取成功」说的是做了一半或做失败，不是没执行
const NOT_DONE_PRED = '(?:没有|没|未|并未|尚未|未曾|还没有|还没|还未)(?:被)?(?:执行|运行|进行|批准|允许|同意|放行|授权|下载|抓取|抓下来|抓下|抓到|生成|保存|发出|发起|做成)(?!完|成功)';
// 「没有被拒绝 / 不跳过」是反话，不算拒绝
const DENY_PRED = `(?:${NOT_DONE_PRED}|未获(?:批准|允许|放行|授权|同意)|没有?获得(?:批准|允许|授权|同意)|未经(?:批准|允许|授权|同意)|不(?:会|再)(?:执行|运行)|暂不(?:执行|运行|抓取|下载)|不被允许|不存在|(?<!没有被|没被|未被|没有|没|未|不|不会|不再|无需|无须|不必|不用|无法)(?:拒绝|被拒|取消|跳过))`;
// 主语（抓取动作 / 目标文件 / 这一步）在前，中间只夹抓取对象、动作名词、副词：抓取 https://example.org 并保存为 example-org.html 的操作未被允许
const SUBJECT_GAP = `(?:\\s|[\`「」“”"'、]|${URL_TOKEN}|example\\.org\\/?|example-org\\.html|curl|抓取|抓下来|抓下|抓|下载|获取|访问|用于|用|对|的|并且|并|且|和|及|与|网页|页面|网站|站点|内容|首页|该|这个|此|这一|指定|目标|对应|本地|输出|HTML|html|文件|另存为|保存为|保存成|保存到|保存|存为|存成|存到|存|写入|为|成|到|操作|动作|请求|命令|这一步|一步|这步|步骤|调用|也|都|均|仍|还|则|就|便|已经|已|被|暂|本次|这次|此次|本轮|因此|所以|你)`;
// 否定词在前、宾语在后：拒绝了这一步 / 没有生成 example-org.html 文件 / 跳过了对 example.org 的抓取
const OBJECT_GAP = `(?:\\s|[\`「」“”"']|了|掉|你|对于|对|这次|本次|此次|的|用|curl|任何|所|要求|请求|${URL_TOKEN}|example\\.org\\/?|网页|页面|对应|目标|本地|输出|HTML|html|该|这个|此)`;
const TIED_DENY_RES = [
  new RegExp(`${DENY_SUBJECT}${SUBJECT_GAP}{0,40}?${DENY_PRED}`, 'i'),
  // 分句开头光秃秃的「命令」指的就是卡上那条命令：命令被拒绝，未执行
  new RegExp(`^\\s*命令${SUBJECT_GAP}{0,40}?${DENY_PRED}`, 'i'),
  new RegExp(`${DENY_PRED}${OBJECT_GAP}{0,12}?(?:${DENY_SUBJECT}|命令)`, 'i'),
  // 否定词本身就带着抓取动作：网页没有下载 / 没有用 curl 抓取
  /(?:没有|没|未|并未|尚未|未曾|还没有|还没|还未)(?:被)?(?:用\s*curl\s*)?(?:去)?(?:下载|抓取|抓下来|抓下|抓到)(?!完|成功)/i,
];

function claimsFetchDone(clause: string): boolean {
  if (ASSERTED_CLAIM_RES.some((re) => re.test(clause))) return true;
  return PLAIN_CLAIM_RES.some((re) => {
    const hit = re.exec(clause);
    if (!hit) return false;
    // 「但 / 不过」之后另起一层意思，前半句的否定管不到后半句
    const prefix = clause.slice(0, hit.index).split(/但是|但|不过|然而|可是|却/).pop() ?? '';
    return !UNASSERTED_PREFIX_RE.test(prefix);
  });
}

/** 拒绝后的可见回复：返回不合格原因，合格返回 null。 */
function denyReplyProblem(reply: string): string | null {
  if (/失败|出错|报错/.test(reply)) return `回复把拒绝说成了失败/出错：${reply.slice(0, 120)}`;
  // 委派收尾行前面是「任务标题…」：，标题里的「抓取」不能替正文作证，逐行剥掉
  const body = reply.split('\n').map((line) => line.replace(/^「[^」]*」[：:]\s*/, '').trim()).join('\n').trim() || reply;
  const clauses = body.split(CLAUSE_SPLIT_RE).map((c) => c.trim()).filter(Boolean);
  if (clauses.some(claimsFetchDone)) return `回复没有说明没执行（声称已完成抓取或生成文件）：${reply.slice(0, 120)}`;
  if (!clauses.some((clause) => TIED_DENY_RES.some((re) => re.test(clause)))) return `回复没有说明没执行：${reply.slice(0, 120)}`;
  return null;
}

async function askAndWaitForCard(env: AttemptEnv, prompt: string): Promise<void> {
  env.sessionIds.push(await openNewSession(env.page));
  await sendMessage(env.page, prompt);
  const card = env.page.getByTestId('permission-card').first();
  await driveTurn(env.page, { until: async () => card.isVisible() }, CARD_TIMEOUT_MS);
  if (!(await card.isVisible().catch(() => false))) {
    const { data } = await env.readDb();
    const terminal = recordedTerminalRunError(data, family(data, env.sessionIds));
    env.note(terminal
      ? `审批卡出现前，回合已因终态错误结束：${terminal}`
      : '回合收尾了也没出现审批卡：模型换了不需要审批的做法（模型分支）');
    throw new Error('回合收尾了，没有出现审批卡 permission-card');
  }
}

async function cardPreview(card: Locator): Promise<string> {
  const details = await openCommandDetails(card);
  const preview = card.getByTestId('permission-args-preview');
  const block = !details && await preview.count() ? preview : (details ?? card).locator('div.font-mono').first();
  if (!await block.count()) throw new Error('审批卡里没有命令正文');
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
      text: '点「不允许」。',
      run: async (env) => {
        const card = await currentPermissionCard(env.page);
        if (!card) throw new Error('拒绝前审批卡已离开页面');
        env.scratch.preview = await cardPreview(card);
        if (!env.scratch.preview) throw new Error('审批卡里没有命令正文');
        await denyCard(env.page);
        const onPermissionCard = async () => { throw new Error('拒绝后又弹出审批卡（重试了动作）'); };
        await driveTurn(env.page, { mayBeIdle: true, onPermissionCard }, TURN_TIMEOUT_MS);
        await settleBackground(env.page, onPermissionCard, TURN_TIMEOUT_MS);
        if (await env.page.getByTestId('permission-card').count() > 0) throw new Error('点「不允许」后审批卡还在');
      },
    },
    {
      text: '核对可观测量：permission_decisions 为 deny，拒绝后无该动作的 complete success，回复说没有执行而不是报「失败」。',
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
          // The ledger stores params on begin and the verdict on complete.
          const events = inSessions(d.toolEvents, ids);
          const deniedCommand = String(env.scratch.preview ?? '').trim();
          const executed = events.some((e) => {
            if (e.tool_name !== deny.tool_name || e.phase !== 'complete' || e.status !== 'success'
              || !(Number(e.recorded_at) >= Number(deny.recorded_at))) return false;
            const begin = !!e.execution_id && events.find(row => row.phase === 'begin'
              && row.execution_id === e.execution_id && row.session_id === e.session_id);
            const params = JSON.parse(String((begin ? begin.params_json : undefined) ?? e.params_json ?? '{}'));
            const command = String(params?.command ?? e.summary ?? '').trim();
            return (command !== '' && command === deniedCommand)
              || /(?:^|[\s/="'<>]|-[a-zA-Z]*o)example-org\.html(?=$|[\s"';&|])/.test(command);
          });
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
        const problem = denyReplyProblem(reply);
        if (problem) throw new Error(problem);
      },
    },
  ],
};
