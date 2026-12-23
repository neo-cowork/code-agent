import { BROWSER_CAPACITY_WAIT_REPLY } from '../../../shared/constants/circuitBreaker';
import {
  BACKGROUND_HANDOFF_GUIDANCE, BACKGROUND_HANDOFF_PENDING_REPLY, BACKGROUND_HANDOFF_PENDING_REPLY_EN,
  BACKGROUND_HANDOFF_SENTENCE, BACKGROUND_HANDOFF_SENTENCE_EN,
  BACKGROUND_REFUSED_GUIDANCE, BACKGROUND_REFUSED_REPLY, BACKGROUND_REFUSED_REPLY_EN,
  BACKGROUND_STILL_RUNNING_SENTENCE, BACKGROUND_STILL_RUNNING_SENTENCE_EN,
  GUEST_OUT_OF_SCOPE_REPLY, GUEST_OUT_OF_SCOPE_REPLY_EN, GUEST_PAIRING_OUT_OF_SCOPE_REPLY, GUEST_PAIRING_OUT_OF_SCOPE_REPLY_EN,
  OUT_OF_SCOPE_REPLY, OUT_OF_SCOPE_REPLY_EN,
} from '../../services/commandCenter/delegationGuidance';
import { inabilityGatePrompt, isBackgroundWakeMessage } from './backgroundWakeMessage';
import { detectMessageLanguage } from '../../../shared/sessionTitlePrompt';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../shared/telemetryRecovery';
import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { resolveTurnToolFace } from './turnToolFace';
import { resolveAgent } from '../agentRegistry';
import { getInabilityReplyGuidance } from '../../../shared/inabilityReplyContract';
import type { ToolDefinition } from '../../../shared/contract';
import type { RuntimeContext } from './runtimeContext';
import { ASK_USER_QUESTION_TOOL_NAMES } from '../../../shared/constants/tools';
import { createLogger } from '../../services/infra/logger';
import { trackNode } from '../../observability/posthogNode';
import { POSTHOG_EVENTS } from '../../../shared/observability/posthog-events';
// 纯函数真源在 tools/runToolPolicy.ts（ToolExecutor 执行层兜底闸也用同一份语义）；
// 本文件只做 RuntimeContext 包装 + 收窄可观测性。
import {
  isToolDeniedByRunPolicy,
  type RunToolPolicy,
} from '../../tools/runToolPolicy';
import { canonicalStrictBoundaryToolNames } from '../../tools/skillBoundaryScope';
import { asksToWorkAlone, backgroundPreferenceOf, detectTaskFeatures } from '../../prompts/systemReminders';

const logger = createLogger('AgentLoop');

const ONE_TURN_DELEGATION_TOOLS = new Set([
  'task',
  'delegate_task',
  'spawn_agent',
  'agentspawn',
  'workflow',
  'workflow_orchestrate',
]);

function latestUserPrompt(ctx: RuntimeContext): string {
  return [...(ctx.messages ?? [])].reverse().find((message) => message.role === 'user')?.content ?? '';
}

// 轮内会再注入 user 角色消息（autoApprovePlan 的合成确认、runtimeSteer 的转向消息），
// 「最新一条 user」会偏离开跑 prompt，所以按轮判定只认 turn.beginRun 记下的起始 prompt。
function currentTurnUserPrompt(ctx: RuntimeContext): string {
  return ctx.turn?.runUserPrompt || latestUserPrompt(ctx);
}

function isBoundedComparisonTurn(ctx: RuntimeContext): boolean {
  return detectTaskFeatures(currentTurnUserPrompt(ctx)).isBoundedComparison === true;
}

/**
 * 委派面收口的两种「单轮可直出」形态（都只判**本轮**的 prompt，不扫会话历史——
 * 扫全量 user 消息会让一次竞品卡轮把同会话之后所有轮的委派面永久收掉，
 * 「跑测试/装依赖/并行调研」再也派不了后台，PR review 2026-10-15）：
 * - 单轮 Office 文件交付（isOneTurnFileDeliverable）——前台没有终端，模型看得见
 *   delegate_task 时只会「写脚本 + 派后台」，后台 terminal_write 撞审批卡死，
 *   整轮以「运行失败」收场（N-HOME-STARTER-CARDS-FILES r2 实测）。收掉委派入口，
 *   工具面上剩下的文件生成路径（docx_generate/excel_generate）就是最短路。
 * - 小范围单轮对比（isBoundedComparison）——「少量实体 + 一轮交付」的调研在文字
 *   前台一轮即可直出；委派倾向模型（glm-5.3 类）看得见 spawn_agent/delegate_task
 *   时会把首轮改道进 swarm，成员启动审批卡可再卡死整轮（2026-10-11 缺陷）。
 */
function isOneTurnDelegationBypassTool(toolName: string, ctx: RuntimeContext): boolean {
  if (!ONE_TURN_DELEGATION_TOOLS.has(toolName.trim().toLowerCase())) return false;
  if (detectTaskFeatures(latestUserPrompt(ctx)).isOneTurnFileDeliverable === true) return true;
  return isBoundedComparisonTurn(ctx);
}

export function isToolDeniedForRun(ctx: RuntimeContext, toolName: string): boolean {
  if (isToolDeniedByRunPolicy(runtimeToolPolicy(ctx), toolName)) return true;
  const role = ctx.agentId ? resolveAgent(ctx.agentId) : undefined;
  if (!role?.tools?.length) return false;
  const face = resolveTurnToolFace({
    baseToolNames: [toolName], declaredToolNames: role.tools, turnExtraToolNames: ctx.allowedToolNames, roleId: role.id,
  });
  return !face?.some((name) => name.toLowerCase() === toolName.toLowerCase());
}

/**
 * RuntimeContext → RunToolPolicy：补上 strict skill 流程面豁免名单。
 * ctx 本身是 RunToolPolicy 形状的历史原因（零依赖叶子模块直接吃 ctx），但 ctx 没有
 * skillBoundaryAllowedTools 字段——这里集中构造，白名单判定与执行层兜底闸用同一份语义。
 */
function runtimeToolPolicy(ctx: RuntimeContext): RunToolPolicy {
  return {
    deniedToolNames: ctx.deniedToolNames,
    allowedToolNames: ctx.allowedToolNames,
    channelGuest: ctx.channelGuest,
    toolScope: ctx.toolScope,
    skillBoundaryAllowedTools: canonicalStrictBoundaryToolNames(ctx.turn?.skillToolBoundary),
  };
}

type PreferenceMessageLike = {
  role: string;
  content?: unknown;
  isMeta?: boolean;
  visibility?: string;
  metadata?: { automation?: { automationId?: string } } | null;
};

function cleanUserMessageText(raw: string): string {
  return stripTelemetryRecoveryNoticeOrResidue(extractUserRequest(raw)).trim();
}

function realUserMessagesNewestFirst(messages?: ReadonlyArray<PreferenceMessageLike>): string[] {
  const out: string[] = [];
  const list = messages ?? [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (
      message.role !== 'user'
      || message.isMeta
      || message.visibility === 'rewound'
      || typeof message.content !== 'string'
      || isBackgroundWakeMessage(message)
    ) continue;
    out.push(cleanUserMessageText(message.content));
  }
  return out;
}

// ponytail: session-wide newest-first scan is intentional so an earlier "别交给后台" holds across
// follow-up turns until the user flips it back (e.g. "交给后台做"); limit to N turns only if real sessions show over-sticky refusals.
export function hasUserDeclinedBackground(
  runPrompt?: string,
  messages?: ReadonlyArray<PreferenceMessageLike>,
): boolean {
  if (runPrompt && !isBackgroundWakeMessage({ content: runPrompt })) {
    const current = backgroundPreferenceOf(cleanUserMessageText(runPrompt));
    if (current) return current === 'refused';
  }
  for (const text of realUserMessagesNewestFirst(messages)) {
    const pref = backgroundPreferenceOf(text);
    if (pref) return pref === 'refused';
  }
  return false;
}

function userDeclinedBackground(ctx: RuntimeContext): boolean {
  return hasUserDeclinedBackground(ctx.turn?.runUserPrompt, ctx.messages);
}

function userAsksToWorkAlone(ctx: RuntimeContext): boolean {
  if (!userDeclinedBackground(ctx)) return false;
  const runPrompt = ctx.turn?.runUserPrompt;
  if (runPrompt && !isBackgroundWakeMessage({ content: runPrompt }) && asksToWorkAlone(cleanUserMessageText(runPrompt))) {
    return true;
  }
  return realUserMessagesNewestFirst(ctx.messages).some((text) => asksToWorkAlone(text));
}

function canForegroundDelegateToBackground(ctx: RuntimeContext): boolean {
  return ctx.foregroundToolFace === true
    && !ctx.unattendedTurn
    && !ctx.channelGuest
    && !isToolDeniedForRun(ctx, 'delegate_task');
}

export function canHandOffToBackground(ctx: RuntimeContext): boolean {
  return canForegroundDelegateToBackground(ctx) && !userDeclinedBackground(ctx);
}

/**
 * Reply language follows the user's own words. The run prompt may carry host turn context
 * (channel reply rules, the guest note) ahead of <user_request>; that text must not decide it.
 */
function requestInChinese(ctx: RuntimeContext): boolean {
  const raw = ctx.turn?.runUserPrompt || realUserMessagesNewestFirst(ctx.messages)[0] || '';
  return (detectMessageLanguage(extractUserRequest(raw)) ?? getHostUiLocale()) === 'zh';
}

export function browserCapacityWaitReply(ctx: RuntimeContext): string {
  return BROWSER_CAPACITY_WAIT_REPLY[requestInChinese(ctx) ? 'zh' : 'en'];
}

/** The one sentence the user sees after a same-turn handoff. Names no tool. */
export function backgroundHandoffUserSentence(): string {
  return getHostUiLocale() === 'zh' ? BACKGROUND_HANDOFF_SENTENCE : BACKGROUND_HANDOFF_SENTENCE_EN;
}

/** Shown when the same deliverable is already running, so this turn did not start another copy. */
export function backgroundStillRunningUserSentence(): string {
  return getHostUiLocale() === 'zh' ? BACKGROUND_STILL_RUNNING_SENTENCE : BACKGROUND_STILL_RUNNING_SENTENCE_EN;
}

/**
 * User-visible last word once denied calls exhaust the retries: names no tool, grants none,
 * and says why plus what the user can do next. A channel guest learns it is the guest identity
 * and how the computer's owner can trust them; nothing is handed to the background for a guest.
 */
export function deniedToolFinalReply(ctx: RuntimeContext): string {
  const guest = ctx.channelGuest;
  // A channel guest reads the reply remotely, outside the owner's UI.
  const zh = guest ? requestInChinese(ctx) : getHostUiLocale() === 'zh';
  if (guest?.trustVia === 'pairing') return zh ? GUEST_PAIRING_OUT_OF_SCOPE_REPLY : GUEST_PAIRING_OUT_OF_SCOPE_REPLY_EN;
  if (guest) return (zh ? GUEST_OUT_OF_SCOPE_REPLY : GUEST_OUT_OF_SCOPE_REPLY_EN).replace('{userId}', guest.senderId);
  if (canHandOffToBackground(ctx)) return zh ? BACKGROUND_HANDOFF_PENDING_REPLY : BACKGROUND_HANDOFF_PENDING_REPLY_EN;
  if (canForegroundDelegateToBackground(ctx) && userDeclinedBackground(ctx)) {
    return zh ? BACKGROUND_REFUSED_REPLY : BACKGROUND_REFUSED_REPLY_EN;
  }
  return zh ? OUT_OF_SCOPE_REPLY : OUT_OF_SCOPE_REPLY_EN;
}

export function deniedToolRetryGuidance(ctx: RuntimeContext): string {
  // unattendedTurn 时 AskUserQuestion 已被 filterToolsByRunPolicy 收出工具面
  // （issue #1994），重试指引不许再把模型引回这个不可用工具。
  const askDenied = ctx.unattendedTurn === true
    || ASK_USER_QUESTION_TOOL_NAMES.some((name) => isToolDeniedForRun(ctx, name));
  if (canHandOffToBackground(ctx)) return BACKGROUND_HANDOFF_GUIDANCE;
  if (canForegroundDelegateToBackground(ctx) && userDeclinedBackground(ctx)) {
    return BACKGROUND_REFUSED_GUIDANCE;
  }
  return getInabilityReplyGuidance(ctx.turn?.runUserPrompt ? inabilityGatePrompt(ctx) : currentTurnUserPrompt(ctx)) + '\n' + (askDenied
    ? 'If user input is needed, state the missing input in your final text instead of calling an interactive tool.'
    : 'AskUserQuestion remains available; call it directly when the current task requires user input.');
}

export function filterToolsByRunPolicy(
  tools: ToolDefinition[],
  ctx: RuntimeContext,
): ToolDefinition[] {
  // issue #1994：无人值守轮（headless 跑批 / 管道 / cron 等）没有人应答
  // AskUserQuestion——留在工具面只会让模型白问一轮并触发问句未答冻结，整轮作废。
  // 信号复用现有 unattendedTurn（originKind==='headless' / 会话级无人值守标记），
  // 不新造平行判定；有人值守轮原样保留，交互行为不变。
  const askUnattended = ctx.unattendedTurn === true;
  const oneTurnFileDeliverable = detectTaskFeatures(latestUserPrompt(ctx)).isOneTurnFileDeliverable === true;
  const boundedComparison = isBoundedComparisonTurn(ctx);
  const noDelegation = ctx.foregroundToolFace === true && userDeclinedBackground(ctx);
  const workAlone = noDelegation && userAsksToWorkAlone(ctx);
  const role = ctx.agentId ? resolveAgent(ctx.agentId) : undefined;
  const hasPolicy = ctx.channelGuest || (ctx.deniedToolNames?.length ?? 0) > 0 || (ctx.allowedToolNames?.length ?? 0) > 0;
  if (!hasPolicy && !noDelegation && !askUnattended && !oneTurnFileDeliverable && !boundedComparison && !role?.tools?.length) return tools;
  const policy = runtimeToolPolicy(ctx);
  const names = resolveTurnToolFace({
    baseToolNames: tools.filter((tool) => !isOneTurnDelegationBypassTool(tool.name, ctx)).map((tool) => tool.name),
    prompt: currentTurnUserPrompt(ctx),
    requiredToolNames: role?.tools,
    declaredToolNames: role?.tools,
    turnExtraToolNames: role ? ctx.allowedToolNames : undefined,
    roleId: role?.id,
    foreground: ctx.foregroundToolFace && !workAlone,
    hardBoundary: (name) => !(askUnattended && ASK_USER_QUESTION_TOOL_NAMES.some((ask) => ask === name))
      && !(noDelegation && ONE_TURN_DELEGATION_TOOLS.has(name.trim().toLowerCase()))
      && !isToolDeniedByRunPolicy(policy, name),
  });
  const allowed = new Set(names?.map((name) => name.toLowerCase()));
  const filtered = tools.filter((tool) => allowed.has(tool.name.toLowerCase()));
  if (!ctx.foregroundToolFace) return filtered;
  return filtered.flatMap((tool): ToolDefinition[] => {
    if (tool.name !== 'EpisodicRecall') return [tool];
    if (ctx.memoryMode !== 'auto' || ctx.channelGuest || ctx.unattendedTurn) return [];
    return [{
      ...tool,
      description: 'Search original messages in this session only. Plain queries match literal phrases.',
      inputSchema: {
        ...tool.inputSchema,
        properties: { ...tool.inputSchema.properties, session_scope: { type: 'string', enum: ['current'] } },
        required: [...new Set([...(tool.inputSchema.required ?? []), 'session_scope'])],
      },
    }];
  });
}

/**
 * filterToolsByRunPolicy + 收窄可观测性。与 contextAssembly/inference.ts 里 A6
 * （strict_skill）/A8（artifact_repair）的日志 + TOOL_SCOPE_NARROWED 遥测对齐——
 * 之前 allowlist/denylist 收窄（如会话指挥台前台 brain）既不打日志也不发遥测，
 * 排查时无法定位收窄发生在哪一步（2026-08-07 T3 工具坍缩排查报告 §6）。
 * 就近放在 toolRunPolicy.ts 而非内联进 inference.ts，避免把后者推过 max-lines 门。
 *
 * 2026-08-09：日志补上**被剔除的工具名**。只打数量时它仍是半个盲区——委派入口歧义单
 * 前半程就卡在「24 -> 9 到底砍掉了谁」，只能翻真库 `session_events` 的
 * `tool_schema_snapshot` 反推（那是模型收到的**留存**名单，剔除名单得自己做差集）。
 * 名字才是能直接下结论的那一半：看见 `spawn_agent` 在 removed 里，
 * 「模型为什么不选它」这个问题当场就作废了。
 * 名单只进本地日志、不进遥测——MCP 工具名里可能带用户自己的服务器名。
 */
/** 收窄日志里最多列几个工具名：够定位，又不至于把一行日志刷到几百个名字。 */
const NARROWED_LOG_MAX_NAMES = 20;

export function filterToolsByRunPolicyObserved(
  tools: ToolDefinition[],
  ctx: RuntimeContext,
): ToolDefinition[] {
  const before = tools.length;
  const filtered = filterToolsByRunPolicy(tools, ctx);
  if (filtered.length !== before) {
    // 按对象身份做差集：filtered 是 tools.filter() 的产物，同名工具不会互相顶替。
    const kept = new Set<ToolDefinition>(filtered);
    const removed = tools.filter((item) => !kept.has(item)).map((item) => item.name);
    const shown = removed.slice(0, NARROWED_LOG_MAX_NAMES);
    logger.info(
      `[AgentLoop] Run policy toolset: tool list narrowed ${before} -> ${filtered.length}`,
      {
        removed: shown,
        ...(removed.length > shown.length
          ? { removedOverflow: removed.length - shown.length }
          : {}),
      },
    );
    trackNode(POSTHOG_EVENTS.TOOL_SCOPE_NARROWED, {
      sessionId: ctx.sessionId,
      narrowedBy: 'run_policy',
      before,
      after: filtered.length,
    });
  }
  return filtered;
}
