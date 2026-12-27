import { parseAdvanceGoalProposal, type AdvanceGoalProposal } from './roleWakeAdvanceInference';
import { resolveExplicitAgentOverride } from '../../agent/explicitAgentOverride';
import { UNATTENDED_TRUST_NOTICE } from '../../../shared/unattendedTrust';
import {
  formatRoleCadenceJobCopy,
  isFactoryRoleCadenceDescription,
  isFactoryRoleCadenceName,
} from '../../../shared/localizeBuiltinRole';
// Role proactivity: cadence/event → budget → wake → decision → history.
import { getHostUiLocale } from '../../config/hostUiLocale';
import { formatWakeReplyLanguage } from '../../prompts/roleWakeReplyLanguage';
import { resolveBackgroundSessionWorkspace } from '../../config/backgroundSessionWorkspace';
import { createLogger } from '../infra/logger';
import { ROLE_ASSETS, ROLE_PROACTIVITY, SWARM_GOAL } from '../../../shared/constants';
import type {
  RoleProactivityConfig,
  RoleProactivityLevel,
  RoleWakeDecision,
  RoleWakeResult,
  RoleWakeTrigger,
} from '../../../shared/contract/roleAssets';
import { instantiateRole, appendRoleHistory, loadRoleHistory, listPersistentRoles, isPersistentRole } from './roleAssetService';
import { runRoleWriteBack } from './roleWriteBack';
import {
  formatTopicPreferencePrompt,
  parseWakeRationale,
  plainWakeSummary,
  stripWakeMarkup,
  topicExcludeHits,
} from './wakeRationale';
import { recordWakeDecision, WAKE_LEDGER_PROMPT } from './roleWakeLedger';
import { beginReportRouting, settleReport } from './roleReportRouting';
import { withRoleWakeAutomation, type WakeRecoveryData } from './roleWakeAutomation';
import { closeOwnedWakeDurableRun, createWakeRunCancellationTracker, isWakeShutdownCancellation } from './roleWakeCancellation';
import { assertUnattendedBudgetAvailable } from './unattendedBudgetGate';
import { getKnownToolNames } from '../../tools/knownToolNames';
import { resolveToolAlias } from '../../services/toolSearch/deferredTools';
import { resolveTurnToolFace } from '../../agent/runtime/turnToolFace';
import { preflightCadence, restoreWakeCheckpoint } from './roleWakePreflight';
import { isFirstWeekCheckinEligible } from './roleFirstWeekCheckin';
import { buildFirstWeekFindWorkPrompt, correctDecisionForUnreadableSources, type ResolvedWakeExternalDelta, storeWakeProposalsFromWake } from './roleWakeFindWork';
import {
  abortedWakeGoal,
  observeGoalPauseFromEvents,
  runWakeWithDenialCheck,
  withGoalPauseAbort,
  withWakeRunTimeout,
  type GoalPauseObservation,
} from './wakeRunGuard';

const logger = createLogger('RoleProactivity');

// 配置解析（设计 §4：settings per-role 覆盖 > 角色 frontmatter > 全局默认）
/** 配置优先级：settings per-role > frontmatter > settings default > ROLE_PROACTIVITY.DEFAULT_LEVEL。 */
export async function resolveRoleProactivityConfig(roleId: string): Promise<RoleProactivityConfig> {
  // 1) settings per-role 覆盖
  let settingsDefault: RoleProactivityLevel | undefined;
  try {
    const { getConfigService } = await import('../core/configService');
    const proactivitySettings = getConfigService().getSettings().roleAssets?.proactivity;
    const override = proactivitySettings?.roles?.[roleId];
    // 整份配置一起走这条优先级链，quietHours 不另开旁路。
    if (override) return override;
    settingsDefault = proactivitySettings?.defaultLevel;
  } catch {
    // ConfigService 未初始化（测试场景）→ 走后续层级
  }

  // 2) 角色 frontmatter（agent 定义；RegisteredAgent extends CoreAgentConfig）
  try {
    const { resolveAgent } = await import('../../agent/agentRegistry');
    const agent = resolveAgent(roleId);
    if (agent?.proactivity) return agent.proactivity;
  } catch {
    // registry 未初始化 → 走默认
  }

  // 3) 全局默认
  const level = settingsDefault ?? (ROLE_PROACTIVITY.DEFAULT_LEVEL as RoleProactivityLevel);
  return { level };
}

/** 等级对应的默认 cron 表达式（realtime 没自定义时也用每日，靠用户填 cadence 提频） */
export function cadenceForConfig(config: RoleProactivityConfig): string | null {
  if (config.level === 'silent') return null;
  return config.cadence || ROLE_PROACTIVITY.DAILY_BRIEF_CRON;
}

function minutesSinceMidnight(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 判断本地时间是否落在免打扰时段内。 start 为闭区间，end 为开区间；start === end 视为空时段。 */
export function isWithinQuietHours(
  now: Date,
  quietHours: RoleProactivityConfig['quietHours'],
): boolean {
  if (!quietHours) return false;
  const start = minutesSinceMidnight(quietHours.start);
  const end = minutesSinceMidnight(quietHours.end);
  if (start === null || end === null || start === end) return false;

  const current = now.getHours() * 60 + now.getMinutes();
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

// 预算护栏（设计 §6：每角色每天最多醒 N 次，cadence + event 合计）
/** 履历中醒来条目的产物标签（按它统计当天醒来次数） */
function wakeHistoryLabel(trigger: RoleWakeTrigger): string {
  return `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(${trigger})`;
}

/** 统计角色当天已醒来的次数（从履历统计，跨重启持久） */
export async function countWakesToday(roleId: string, now = new Date()): Promise<number> {
  const today = now.toISOString().slice(0, 10);
  const entries = await loadRoleHistory(roleId, Number.MAX_SAFE_INTEGER);
  return entries.filter(
    (line) => line.startsWith(`- ${today} `) && line.includes(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX),
  ).length;
}

// 醒来 prompt（设计 §3.1）
export function buildWakePrompt(
  trigger: RoleWakeTrigger,
  extraContext?: string,
  config?: RoleProactivityConfig,
  externalDeltaSection?: string,
): string {
  const lines = [
    trigger === 'cadence' ? ROLE_ASSETS.WAKE_PROMPT_HEAD_CADENCE : ROLE_ASSETS.WAKE_PROMPT_HEAD_EVENT,
    '',
    '你的任务：',
    '1. 读你的工作履历（上面角色资产注入块里），找出你经手过的产物',
    '2. 逐个检查这些产物的现状（文件还在吗、内容有没有需要跟进的）',
    '3. 四选一决策并执行：',
    '   - 【推进 advance】产物有明确的下一步：',
    ...(trigger === 'cadence' ? [
      '       · 履历或产物里出现 TODO 时，先核实状态和归属。孤立的 TODO、自然语言描述或已完成的事项都不能作为推进依据。仅在确认有明确、未完成且属于你的下一步时，才可选择 advance，并给出以下目标提案：',
    ] : [
      '       · 履历或产物里出现 TODO、未完成待办、"下一步需要"、可验证的本地修复/创建/修改动作时，必须选择 advance',
      '       · 一步就能做完 → 直接做，做完汇报',
      '       · 需要多步推进（修复+验证、重构+测试等）→ 不要自己零散地做，改为给出一个目标提案，',
      '         系统会为它发起一个带完成判定的正式 goal run（干完必须过验证闸才算数）：',
    ]),
    '           <goal>用一句话写清要达成什么</goal>',
    '           <verify>验收用的 shell 命令，退出码 0 即达成（能写就写，写不出可省略）</verify>',
    '   - 【汇报 report】发现了值得用户知道的变化/问题 → 写简报',
    '   - 【建议 suggest】有改进想法但需要用户拍板 → 列出建议',
    '   - 【沉默 silence】检查完没有值得说的 → 直接结束（沉默是合法结果，不要为了显得有用而硬找话说）',
    `4. 回复末尾必须带决策标记，格式：<decision>advance</decision> 或 <decision>report</decision> 或 <decision>suggest</decision> 或 <decision>silence</decision>`,
    '5. 若决策是 report 或 suggest，末尾还必须带：',
    '   <rationale>为什么现在值得打扰用户，最多两句。必须来自你实际检查到的履历或产物，不许事后编。</rationale>',
    '   <evidence>依据：会话 / 文件 / 记忆条目的引用；没有就留空</evidence>',
    ...WAKE_LEDGER_PROMPT,
    '',
    `预算约束：你最多有 ${ROLE_PROACTIVITY.WAKE_MAX_ITERATIONS} 轮工具调用，超出会被强制结束，重要的事先做。`,
  ];
  const topicBlock = config ? formatTopicPreferencePrompt(config) : '';
  if (topicBlock) lines.push('', topicBlock);
  if (externalDeltaSection) lines.push('', externalDeltaSection);
  if (extraContext) lines.push('', '本次唤醒的额外上下文：', extraContext);
  lines.push(...formatWakeReplyLanguage(getHostUiLocale()));
  return lines.join('\n');
}

/** 从醒来产出解析四选一决策（提取不到时保守兜底为"汇报"，设计 §3.2） */
export function parseWakeDecision(finalOutput: string): RoleWakeDecision {
  const match = finalOutput.match(ROLE_PROACTIVITY.DECISION_TAG_PATTERN);
  if (match) {
    return match[1].toLowerCase() as RoleWakeDecision;
  }
  return ROLE_PROACTIVITY.FALLBACK_DECISION as RoleWakeDecision;
}

// 醒来循环（设计 §3）
export interface WakeRoleOptions {
  executionId?: string;
  /** event 触发时的来源会话（长任务所在会话） */
  sourceSessionId?: string;
  /** event 触发时传入的 run 产出摘要（角色总结 + next steps 的输入） */
  runSummary?: string;
  /** 角色醒来完成后发回来源会话并触发下一步的显式交接提示词 */
  handoffPrompt?: string;
  /** 工作目录（项目记忆 key）；不传用当前会话的 */
  workspacePath?: string;
  /** 醒来 run 墙钟超时（ms，主醒来与 advance goal run 各生效一次）；
   *  缺省 ROLE_PROACTIVITY.WAKE_TIMEOUT_MS（测试注入短超时用，不写魔法数字）。 */
  wakeTimeoutMs?: number;
}

// Keep overlapping cadence/event attempts from checking the cap against the same history.
const activeWakeSlots = new Map<string, number>();

/** 角色醒来完整循环。 返回 RoleWakeResult（cron 执行记录 / E2E 验收用），不向上抛业务异常 （基础设施异常如 orchestrator 不可用仍会抛，让 cron 执行记录标 failed）。 */
export async function wakeRole(
  roleId: string,
  trigger: RoleWakeTrigger,
  options?: WakeRoleOptions,
): Promise<RoleWakeResult> {
  const now = new Date();
  const key = JSON.stringify([roleId, now.toISOString().slice(0, 10)]);
  const active = activeWakeSlots.get(key) ?? 0;
  activeWakeSlots.set(key, active + 1);
  try {
    return await runRoleWake(roleId, trigger, options, now, active);
  } finally {
    const remaining = (activeWakeSlots.get(key) ?? 1) - 1;
    if (remaining) activeWakeSlots.set(key, remaining);
    else activeWakeSlots.delete(key);
  }
}

async function runRoleWake(
  roleId: string, trigger: RoleWakeTrigger, options: WakeRoleOptions | undefined, now: Date, active: number,
): Promise<RoleWakeResult> {
  // Check persistence before any history write so a stale cron job cannot recreate a deleted role.
  if (!(await isPersistentRole(roleId))) {
    throw new Error(`Role "${roleId}" is not a persistent role (no roles/${roleId}/ directory); cannot wake it via ${trigger}`);
  }

  // ---- 步骤 0.5：等级检查（silent 档不醒）----
  const config = await resolveRoleProactivityConfig(roleId);
  if (config.level === 'silent') {
    logger.info('Wake skipped: role is silent', { roleId, trigger });
    return { roleId, trigger, status: 'skipped', skipReason: 'silent_level' };
  }

  // ---- 步骤 1：预算检查（设计 §6）----
  const wakesToday = await countWakesToday(roleId, now) + active;
  if (wakesToday >= ROLE_PROACTIVITY.MAX_WAKES_PER_DAY) {
    logger.warn('Wake skipped: daily budget exceeded', { roleId, trigger, wakesToday });
    return {
      roleId,
      trigger,
      status: 'skipped',
      skipReason: `daily_budget_exceeded (${wakesToday}/${ROLE_PROACTIVITY.MAX_WAKES_PER_DAY})`,
    };
  }

  // ---- 步骤 1.5：免打扰时段（本次丢弃，不顺延）----
  const withinQuietHours = isWithinQuietHours(now, config.quietHours);
  if (withinQuietHours) {
    logger.info('Wake skipped: within quiet hours', {
      roleId,
      trigger,
      quietHours: config.quietHours,
    });
    return { roleId, trigger, status: 'skipped', skipReason: 'quiet_hours' };
  }

  const { getSessionManager } = await import('../infra/sessionManager');
  const { getConfigService } = await import('../core/configService');
  const { resolveSessionDefaultModelConfig } = await import('../core/sessionDefaults');

  const sessionManager = getSessionManager();
  const configService = getConfigService();
  const settings = configService.getSettings();
  const currentSessionId = sessionManager.getCurrentSessionId();
  const currentSession = currentSessionId ? await sessionManager.getSession(currentSessionId) : null;
  const workspacePath = options?.workspacePath
    ?? await resolveBackgroundSessionWorkspace(currentSession?.workingDirectory, settings, roleId, 'role-wake');

  const recordDecision = (input: Parameters<typeof recordWakeDecision>[4]) =>
    recordWakeDecision(roleId, trigger, workspacePath, now.getTime(), input);

  // Event wakes have a run summary of their own and never consume cadence checkpoints.
  let preflight: Awaited<ReturnType<typeof preflightCadence>> | undefined;
  let externalDelta: ResolvedWakeExternalDelta | undefined;
  let firstWeekPrompt: string | undefined;
  if (trigger === 'cadence') {
    const { allowedToolNames } = await resolveWakeRunToolScope(roleId);
    preflight = await preflightCadence(roleId, workspacePath, config, allowedToolNames);
    if (preflight.skipReason) {
      if (preflight.skipReason === 'no_delta') await recordDecision({ decision: 'silence', silenceReason: 'no_delta' });
      return { roleId, trigger, status: 'skipped', skipReason: preflight.skipReason };
    }
    externalDelta = preflight.externalDelta;
    if (preflight.empty && await isFirstWeekCheckinEligible(roleId, now, withinQuietHours, wakesToday)) {
      firstWeekPrompt = await buildFirstWeekFindWorkPrompt(roleId, config);
    } else if (preflight.empty) {
      logger.info('Wake resolved to silence: no products in history', { roleId, trigger });
      await appendRoleHistory(roleId, {
        date: now.toISOString().slice(0, 10),
        artifactLabel: wakeHistoryLabel(trigger),
        artifactRef: '-',
        summary: '巡检无需行动（履历中没有产物）',
      });
      const decision = await recordDecision({ decision: 'silence', silenceReason: 'no_products' });
      return { roleId, trigger, status: 'completed', decision, summary: '履历中没有产物，无需巡检' };
    }
  }

  // ---- 步骤 3：实例化（带记忆）----
  const instantiation = await instantiateRole(roleId, trigger, {
    task: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}（${trigger}）`,
    workspacePath,
  });

  // ---- 步骤 4：创建醒来会话（origin 标记 role-cadence，防 event 递归触发）----
  const titleStamp = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const session = await sessionManager.createSession({
    title: `${roleId} · ${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX} ${titleStamp}`,
    // Let the resolver use the configured default when there is no current session.
    modelConfig: resolveSessionDefaultModelConfig({
      provider: settings.model?.provider || currentSession?.modelConfig.provider,
      model: settings.model?.model || currentSession?.modelConfig.model,
      temperature: settings.model?.temperature ?? currentSession?.modelConfig.temperature,
      maxTokens: settings.model?.maxTokens ?? currentSession?.modelConfig.maxTokens,
    }),
    workingDirectory: workspacePath,
    type: 'schedule',
    origin: {
      kind: 'cron',
      name: ROLE_PROACTIVITY.CADENCE_JOB_TAG,
      metadata: { roleId, trigger, sourceSessionId: options?.sourceSessionId },
    },
  });

  return runWakeSession({
    roleId, trigger, session, workspacePath, config, instantiation, options, externalDelta, preflight, now, firstWeekPrompt,
  });
}

export async function resumeWakeSession(input: {
  roleId: string; trigger: RoleWakeTrigger; sessionId: string; workspacePath: string;
  runId: string; sourceMessageId: string; denied: boolean; recovery: WakeRecoveryData;
}): Promise<RoleWakeResult> {
  const { roleId, trigger, sessionId, workspacePath, recovery } = input;
  const instantiation = await instantiateRole(roleId, trigger, {
    task: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}（${trigger}）`, workspacePath,
  });
  return runWakeSession({
    roleId, trigger, session: { id: sessionId }, workspacePath, instantiation, resume: input,
    config: await resolveRoleProactivityConfig(roleId), now: new Date(recovery.startedAt),
    preflight: { unreadable: recovery.unreadable,
      ...(recovery.checkpoint && restoreWakeCheckpoint(roleId, workspacePath, recovery.checkpoint)) },
    externalDelta: recovery.externalSources ? { sourceNames: recovery.externalSources } : undefined,
  });
}

async function runWakeSession(input: {
  roleId: string; trigger: RoleWakeTrigger; session: { id: string }; workspacePath?: string;
  config: RoleProactivityConfig; instantiation: Awaited<ReturnType<typeof instantiateRole>>;
  options?: WakeRoleOptions; externalDelta?: ResolvedWakeExternalDelta; now: Date;
  preflight?: Partial<Awaited<ReturnType<typeof preflightCadence>>>;
  resume?: Parameters<typeof resumeWakeSession>[0];
  firstWeekPrompt?: string;
}): Promise<RoleWakeResult> {
  const { roleId, trigger, session, workspacePath, config, instantiation, options, externalDelta, preflight, now, resume } = input;
  const { getSessionManager } = await import('../infra/sessionManager');
  const sessionManager = getSessionManager();
  const recordDecision = (value: Parameters<typeof recordWakeDecision>[4]) =>
    recordWakeDecision(roleId, trigger, workspacePath, now.getTime(), value);
  const firstWeekCheckin = !!input.firstWeekPrompt || !!resume?.recovery.firstWeekCheckin;
  const finishRouting = beginReportRouting(session.id, roleId);
  return withRoleWakeAutomation({
    resuming: !!resume,
    recovery: { startedAt: now.getTime(), executionId: options?.executionId,
      checkpoint: preflight?.checkpoint, unreadable: preflight?.unreadable,
      externalSources: externalDelta?.section ? externalDelta.sourceNames : undefined,
      ...(firstWeekCheckin ? { firstWeekCheckin } : {}) },
    sessionId: session.id, roleId, trigger, sourceSessionId: options?.sourceSessionId,
    title: `${roleId} · ${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}`, handoffPrompt: options?.handoffPrompt,
  }, async () => {
    // ---- 步骤 5：跑实例（角色 agent 定义 + 记忆注入 + 迭代数硬约束）----
    // 双路径：Electron main 走 TaskManager orchestrator（UI 事件路由 / 权限弹窗）；
    // webServer/headless（发行版后端）走 cli/bootstrap createAgentLoop（与 /api/run 同源）。
    // 无人值守必须套墙钟超时（D3）：run 挂死时取消底层 run 并抛错，cron 执行行标 failed。
    const wakePrompt = input.firstWeekPrompt ?? buildWakePrompt(trigger, options?.runSummary, config, externalDelta?.section);
    const { getTaskManager } = await import('../../task');
    const tm = getTaskManager();
    const orchestrator = tm.getOrCreateCurrentOrchestrator(session.id);
    const wakeTimeoutMs = options?.wakeTimeoutMs ?? ROLE_PROACTIVITY.WAKE_TIMEOUT_MS;
    assertUnattendedBudgetAvailable();

    const cancellation = createWakeRunCancellationTracker({ sessionId: session.id, runId: resume?.runId, taskManager: tm, runStartedAt: Date.now() });
    let degraded: boolean;
    try {
      degraded = await runWakeWithDenialCheck(session.id, { roleId, trigger }, async () => {
        if (orchestrator) {
          if (workspacePath) tm.setWorkingDirectory(session.id, workspacePath);
          // 醒来是无人值守运行：与 cron agent 同口径走 async_agent，预算记到无人值守池而非前台池。
          orchestrator.setExecutionTopology('async_agent');
          const wakeTools = await resolveWakeRunToolScope(roleId);
          try {
            const runOptions = {
              mode: 'normal' as const,
              inputSource: 'automation' as const,
              systemInstructions: [UNATTENDED_TRUST_NOTICE],
              disableAutoAgent: true,
              agentOverrideId: roleId,
              turnSystemContext: instantiation.contextBlock ? [instantiation.contextBlock] : undefined,
              maxIterations: ROLE_PROACTIVITY.WAKE_MAX_ITERATIONS,
              ...(wakeTools.allowedToolNames ? { allowedToolNames: wakeTools.allowedToolNames } : {}),
              ...(wakeTools.deniedToolNames?.length ? { deniedToolNames: wakeTools.deniedToolNames } : {}),
            };
            await withWakeRunTimeout(async () => {
              if (!resume) return orchestrator.sendMessage(wakePrompt, undefined, runOptions);
              logger.info('Resuming expert wake', { runId: resume.runId, roleId, ...wakeTools });
              await tm.resumeExistingDurableRun(session.id, resume.runId, await sessionManager.getMessages(session.id),
                { ...runOptions, recoveredWorkingDirectory: workspacePath }, undefined, resume.sourceMessageId);
            }, {
              roleId, sessionId: session.id, phase: 'wake-run', timeoutMs: wakeTimeoutMs,
              cancel: () => orchestrator.cancel(), settled: () => tm.whenAgentEventsSettled(session.id),
            });
          } finally {
            tm.cleanup(session.id);
          }
        } else {
          if (resume) throw new Error('WAKE_RUNTIME_UNAVAILABLE');
          await runWakeViaCliLoop({
            sessionId: session.id, roleId, wakePrompt, contextBlock: instantiation.contextBlock,
            workspacePath, timeoutMs: wakeTimeoutMs, onEvent: cancellation.observeCliEvent,
          });
        }
      });
    } finally {
      cancellation.dispose();
    }

    if ((await cancellation.resolve()).cancelled) {
      const status = isWakeShutdownCancellation() ? 'interrupted' : 'cancelled';
      if (resume) await closeOwnedWakeDurableRun(resume.runId, session.id);
      return { roleId, trigger, status, sessionId: session.id };
    }

    // Both runtimes persist the assistant output to the session.
    const sessionWithMessages = await sessionManager.getSession(session.id);
    const assistantMessages = (sessionWithMessages?.messages ?? []).filter((m) => m.role === 'assistant' && m.content);
    const finalOutput = assistantMessages.length > 0 ? assistantMessages[assistantMessages.length - 1].content : '';

    const advanceSuppressed = degraded || resume?.denied;
    const parsedDecision = parseWakeDecision(finalOutput);
    const proposal = advanceSuppressed || firstWeekCheckin ? null : parseAdvanceGoalProposal(finalOutput);
    let decision = proposal ? 'advance' : parsedDecision;
    const parsedRationale = parseWakeRationale(finalOutput);
    // exclude 是硬约束：命中则压成 silence。rationale 解析失败不影响原决策。
    const excludeSource = [finalOutput, parsedRationale.rationale ?? ''].join('\n');
    const excluded = topicExcludeHits(excludeSource, config.topicsExclude);
    if (excluded) {
      logger.info('Wake decision forced to silence: excluded topic', { roleId, trigger, parsedDecision });
      decision = 'silence';
    }
    if (externalDelta && (externalDelta.section || resume) && !excluded) decision = correctDecisionForUnreadableSources({ decision, finalOutput, sourceNames: externalDelta.sourceNames, roleId });
    const stored = firstWeekCheckin && (excluded || advanceSuppressed)
      ? 0 : await storeWakeProposalsFromWake({ roleId, finalOutput, config });
    if (firstWeekCheckin && !excluded) decision = stored > 0 ? 'suggest' : 'silence';
    const wakeText = stripWakeMarkup(finalOutput);
    let summary = plainWakeSummary(wakeText, parsedRationale.rationale);
    // ---- 步骤 6.5：advance 合流（P4）——多步推进升级为带完成判定的 goal run ----
    // 醒来实例是侦察兵（便宜，判断要不要推进/推进什么）；goal run 是执行者（带闸，干完过验证）。
    // 仅当 advance 且模型给出 <goal> 提案时升级；提案缺省 → 按普通 advance（侦察兵已自己做完）处理。
    let advanceGoal: Pick<RoleWakeResult, 'advanceGoalStatus' | 'advanceGoalPauseReason'> = { advanceGoalStatus: undefined };
    if (decision === 'advance' && proposal) {
      logger.info('Advance → goal run', { roleId, goal: proposal.goal, hasVerify: !!proposal.verify });
      assertUnattendedBudgetAvailable();
      advanceGoal = await launchAdvanceGoalRun({
        sessionId: session.id,
        roleId,
        proposal,
        contextBlock: instantiation.contextBlock,
        workspacePath,
        orchestrator: tm.getOrCreateCurrentOrchestrator(session.id),
        taskManager: tm,
        timeoutMs: wakeTimeoutMs,
      });
      summary = `[goal:${advanceGoal.advanceGoalStatus}] ${proposal.goal}`.slice(0, ROLE_PROACTIVITY.HISTORY_SUMMARY_MAX_CHARS);
    }

    const committedDecision = await recordDecision({
      decision, finalOutput, rationale: parsedRationale.rationale, summary,
      preserveReport: parsedDecision === 'silence' || preflight?.unreadable,
      ...(preflight?.unreadable ? { preflightUnreadable: true } : {}),
      ...(excluded ? { silenceReason: 'excluded_topic' } : {}),
    });
    if (committedDecision !== decision) summary = '';
    decision = committedDecision;
    const last = sessionWithMessages?.messages?.at(-1);
    if (last?.role === 'assistant' && !last.isMeta && !last.toolCalls?.length && last.content === finalOutput) {
      settleReport(roleId, session.id, decision, finalOutput, last.id);
    }

    // ---- 步骤 7：沉默处理（归档会话，不打扰用户）----
    if (decision === 'silence') {
      await sessionManager.archiveSession(session.id);
      logger.info('Wake completed silently, session archived', { roleId, trigger, sessionId: session.id });
    } else {
      // ---- 步骤 8：非沉默推送（会话留在列表；realtime 档加桌面通知）----
      if (config.level === 'realtime') {
        const { notificationService } = await import('../infra/notificationService');
        notificationService.notifyRoleWakeOutput({
          sessionId: session.id,
          title: `${roleId} · ${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}`,
          body: summary, roleId,
        });
      }
      logger.info('Wake completed with output', { roleId, trigger, decision, sessionId: session.id });
    }

    // ---- 步骤 8.5：suggest/report 才把 rationale 写进助手消息（沉默/推进不展示「没有记录理由」）----
    const recordWhy = decision === 'suggest' || decision === 'report';
    const lastAssistant = assistantMessages.length > 0 ? assistantMessages[assistantMessages.length - 1] : undefined;
    if (recordWhy && lastAssistant?.id) {
      try {
        await sessionManager.updateMessage(lastAssistant.id, {
          metadata: {
            ...(lastAssistant.metadata ?? {}),
            wakeRationale: {
              ...(parsedRationale.rationale ? { rationale: parsedRationale.rationale } : {}),
              ...(parsedRationale.evidence ? { evidence: parsedRationale.evidence } : {}),
              missing: parsedRationale.missing,
            },
          },
        });
      } catch (err) {
        logger.warn('Wake rationale metadata persist failed', { roleId, error: String(err) });
      }
    }

    // ---- 步骤 9：写回履历（含沉默；决策入履历便于统计沉默率）+ 记忆写回 ----
    // why 是履历独立字段，不拼进 summary 尾巴，也不走 summary 截断。
    const today = now.toISOString().slice(0, 10);
    const historySummary = decision === 'silence'
      ? (excluded ? '命中排除话题，已停止汇报' : '巡检无需行动')
      : `[${decision}] ${summary || '（无摘要）'}`;
    await appendRoleHistory(roleId, {
      date: today,
      artifactLabel: wakeHistoryLabel(trigger),
      artifactRef: '-',
      summary: historySummary,
      ...(recordWhy ? {
        why: parsedRationale.missing ? '(missing)' : parsedRationale.rationale,
        ...(parsedRationale.evidence ? { evidence: parsedRationale.evidence } : {}),
      } : {}),
    });

    if (!advanceSuppressed && !advanceGoal.advanceGoalPauseReason && advanceGoal.advanceGoalStatus !== 'aborted') {
      await preflight?.commit?.(finalOutput, sessionWithMessages?.messages ?? []);
    }
    if (decision !== 'silence' && !firstWeekCheckin) {
      // 记忆写回异步执行（quick model 判断 + write gate），失败只记日志
      runRoleWriteBack({
        roleId,
        workspacePath,
        taskPrompt: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}（${trigger} 触发）`,
        finalOutput,
        sessionId: session.id,
      }).catch((err) => logger.warn('Wake write-back failed', { roleId, error: String(err) }));
    }

    // RoleWake hook 事件（可扩展性：用户可挂自己的 command/http hook 转发）
    fireRoleWakeHook(roleId, trigger, decision, session.id, workspacePath).catch(
      (err) => logger.warn('RoleWake hook failed', { roleId, error: String(err) }),
    );

    return {
      roleId,
      trigger,
      status: 'completed',
      decision,
      sessionId: session.id,
      summary,
      ...advanceGoal,
      ...(recordWhy ? {
        ...(parsedRationale.rationale ? { rationale: parsedRationale.rationale } : {}),
        ...(parsedRationale.evidence ? { evidence: parsedRationale.evidence } : {}),
        rationaleMissing: parsedRationale.missing,
      } : {}),
    };
  }).finally(finishRouting);
}

// event 入口：长任务跑完触发（设计 §2.2）
/** 本次 run 中 spawn 过的持久化角色（sessionId → roleIds），run 结束后据此触发 event 醒来 */
const roleParticipationBySession = new Map<string, Set<string>>();

/** 记录角色参与（subagentExecutor 在持久化角色子代理结束时调用） */
export function recordRoleParticipation(sessionId: string, roleId: string): void {
  let roles = roleParticipationBySession.get(sessionId);
  if (!roles) {
    roles = new Set();
    roleParticipationBySession.set(sessionId, roles);
  }
  roles.add(roleId);
}

/** 取出并清空一个会话的角色参与记录 */
function takeRoleParticipation(sessionId: string): string[] {
  const roles = [...(roleParticipationBySession.get(sessionId) ?? [])];
  roleParticipationBySession.delete(sessionId);
  return roles;
}

/** 长任务跑完触发参与角色醒来（runFinalizer 在 run 成功收尾后 fire-and-forget 调用）。 条件（设计 §2.2）：run 达到长任务门槛 + 本次 run spawn 过持久化角色 + 非醒来会话（防递归）。 */
export async function triggerEventWakes(sessionId: string, iterations: number, runSummary?: string): Promise<void> {
  // 长任务门槛不满足 → 清记录直接返回
  if (iterations < ROLE_PROACTIVITY.LONG_TASK_MIN_TURNS) {
    const dropped = takeRoleParticipation(sessionId);
    if (dropped.length > 0) {
      logger.debug('Event wake skipped: below long-task threshold', { sessionId, iterations, dropped });
    }
    return;
  }

  const participants = takeRoleParticipation(sessionId);
  if (participants.length === 0) {
    logger.debug('Event wake skipped: no role participation in this run', { sessionId, iterations });
    return;
  }

  // 只有持久化角色才有资格被 event 唤醒（参与记录里可能混入 explore/coder 等内置瞬时 agent）
  const roles: string[] = [];
  for (const roleId of participants) {
    if (await isPersistentRole(roleId)) roles.push(roleId);
  }
  if (roles.length === 0) {
    logger.debug('Event wake skipped: no persistent roles participated', { sessionId, participants });
    return;
  }

  // 防递归：醒来会话自己结束不再触发 event 醒来
  try {
    const { getSessionManager } = await import('../infra/sessionManager');
    const session = await getSessionManager().getSession(sessionId, 1);
    if (session?.origin?.name === ROLE_PROACTIVITY.CADENCE_JOB_TAG) {
      logger.debug('Event wake skipped: session is itself a wake session', { sessionId });
      return;
    }
  } catch {
    // 会话读取失败不阻塞（保守继续触发，wakeRole 内部还有预算护栏）
  }

  logger.info('Long task completed, triggering event wakes', { sessionId, iterations, roles });
  for (const roleId of roles) {
    wakeRole(roleId, 'event', { sourceSessionId: sessionId, runSummary }).catch((err) =>
      logger.warn('Event wake failed', { roleId, sessionId, error: String(err) }),
    );
  }
}

// cadence cron job 同步注册（设计 §2.1，参考 memory-consolidation 幂等模式）
/** 应用启动时调用：扫描所有持久化角色的主动性配置，按需注册/更新/清理 cadence cron job。 幂等：以 ROLE_PROACTIVITY.CADENCE_JOB_TAG 为标识，每个角色一个 job。 */
export async function syncCadenceJobs(): Promise<{ registered: string[]; removed: string[] }> {
  const { getCronService } = await import('../../cron/cronService');
  const cron = getCronService();

  let uiLanguage: 'zh' | 'en' | null = null;
  try {
    const { getConfigService } = await import('../core/configService');
    const configured = getConfigService().getSettings()?.ui?.language;
    if (configured === 'en' || configured === 'zh') uiLanguage = configured;
  } catch {
    uiLanguage = null;
  }
  const createLanguage: 'zh' | 'en' = uiLanguage ?? 'zh';

  const registered: string[] = [];
  const removed: string[] = [];

  const roles = await listPersistentRoles();
  const existingJobs = cron.listJobs({ tags: [ROLE_PROACTIVITY.CADENCE_JOB_TAG] });
  const jobByRole = new Map<string, (typeof existingJobs)[number]>();
  for (const job of existingJobs) {
    const action = job.action;
    if (action.type === 'role-wake') {
      jobByRole.set(action.roleId, job);
    }
  }

  for (const roleId of roles) {
    const config = await resolveRoleProactivityConfig(roleId);
    const cadence = cadenceForConfig(config);
    const existing = jobByRole.get(roleId);
    jobByRole.delete(roleId);

    if (!cadence) {
      // silent 档：有旧 job 则清掉
      if (existing) {
        await cron.deleteJob(existing.id);
        removed.push(roleId);
      }
      continue;
    }

    if (existing) {
      const existingExpression = existing.schedule.type === 'cron' ? existing.schedule.expression : null;
      const scheduleChanged = existingExpression !== cadence;
      const copy = uiLanguage ? formatRoleCadenceJobCopy(roleId, uiLanguage) : null;
      const nameChanged = copy !== null
        && isFactoryRoleCadenceName(existing.name, roleId)
        && existing.name !== copy.name;
      const descriptionChanged = copy !== null
        && isFactoryRoleCadenceDescription(existing.description, roleId)
        && existing.description !== copy.description;
      if (scheduleChanged || nameChanged || descriptionChanged) {
        await cron.updateJob(existing.id, {
          ...(scheduleChanged ? { schedule: { type: 'cron', expression: cadence } } : {}),
          ...(nameChanged && copy ? { name: copy.name } : {}),
          ...(descriptionChanged && copy ? { description: copy.description } : {}),
        });
        if (scheduleChanged) registered.push(roleId);
      }
      continue;
    }

    const createCopy = formatRoleCadenceJobCopy(roleId, createLanguage);
    await cron.createJob({
      name: createCopy.name,
      description: createCopy.description,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: cadence },
      action: { type: 'role-wake', roleId },
      enabled: true,
      tags: [ROLE_PROACTIVITY.CADENCE_JOB_TAG],
    });
    registered.push(roleId);
  }

  // 角色目录已删但 job 还在 → 清理
  for (const [roleId, orphanJob] of jobByRole) {
    await cron.deleteJob(orphanJob.id);
    removed.push(roleId);
  }

  if (registered.length > 0 || removed.length > 0) {
    logger.info('Cadence jobs synced', { registered, removed });
  }
  return { registered, removed };
}

// 内部 helpers
/**
 * 醒来 run 的工具面。
 * 角色声明了工具：从声明出发，先丢掉对外副作用工具（醒来时没有人在场），
 * 再套 resolveRoleToolBoundary，空结果用拒绝全部哨兵而不是「不限制」。
 * 角色没声明工具（空或缺失）：不发明白名单，只把已知名册里的对外副作用工具放进 deniedToolNames。
 * wake_noop 不在这条路径上使用，不额外塞进名单。
 */
export async function resolveWakeRunToolScope(roleId: string): Promise<{
  allowedToolNames?: string[];
  deniedToolNames?: string[];
}> {
  let declared: readonly string[] | undefined;
  try {
    const { resolveAgent } = await import('../../agent/agentRegistry');
    declared = resolveAgent(roleId)?.tools;
  } catch {
    declared = undefined;
  }

  if (!declared || declared.length === 0) {
    const known = [...getKnownToolNames(), 'mail_send'];
    const allowed = new Set(resolveTurnToolFace({ baseToolNames: known, roleId, wake: true })?.map((name) => resolveToolAlias(name).toLowerCase()));
    const deniedToolNames = known.filter((name) => !allowed.has(resolveToolAlias(name).toLowerCase()));
    return deniedToolNames.length > 0 ? { deniedToolNames: [...new Set(deniedToolNames)] } : {};
  }

  return { allowedToolNames: resolveTurnToolFace({ declaredToolNames: declared, roleId, wake: true }) };
}

/** headless 路径没有 orchestrator：自建 run 级 executor 并标 async_agent，预算才进无人值守池。 */
async function createUnattendedRunExecutor(sessionId: string, workingDirectory: string) {
  const { createRunToolExecutor } = await import('../../../cli/bootstrap');
  const { createRunContext } = await import('../../runtime/runContext');
  const runContext = createRunContext({ sessionId, workspace: workingDirectory });
  const executor = createRunToolExecutor(runContext);
  executor.setExecutionTopology('async_agent');
  return { executor, runContext };
}

/** headless 醒来路径：cli/bootstrap createAgentLoop（与 /api/run 同源的执行链路）。 webServer（发行版后端）没有 Electron main 的 TaskManager orchestrator，走这条。 角色身份走 config.agentOverride，记忆注入块通过 config.systemPrompt 附加；工具面走 resolveWakeRunToolScope。 */
async function runWakeViaCliLoop(params: {
  sessionId: string;
  roleId: string;
  wakePrompt: string;
  contextBlock: string | null;
  workspacePath?: string;
  timeoutMs: number;
  onEvent?: (event: import('../../../shared/contract').AgentEvent) => void;
}): Promise<void> {
  const { createCLIAgent } = await import('../../../cli/adapter');
  const { createAgentLoop } = await import('../../../cli/bootstrap');

  const agent = await createCLIAgent({
    ...(params.workspacePath ? { project: params.workspacePath } : {}),
    json: true,
  });
  const config = agent.getConfig();

  // Match first-wake: the role replaces the generic agent identity; assets remain an appended context.
  config.agentOverride = resolveExplicitAgentOverride(params.roleId) ?? undefined;
  config.systemPrompt = params.contextBlock ?? '';
  config.systemInstructions = [UNATTENDED_TRUST_NOTICE];
  config.maxIterations = ROLE_PROACTIVITY.WAKE_MAX_ITERATIONS;
  // 角色醒来是无人值守发起，不进上线后评测分母。
  config.originKind = 'headless';
  const wakeTools = await resolveWakeRunToolScope(params.roleId);
  if (wakeTools.allowedToolNames) config.allowedToolNames = wakeTools.allowedToolNames;
  if (wakeTools.deniedToolNames?.length) {
    config.deniedToolNames = [...new Set([...(config.deniedToolNames ?? []), ...wakeTools.deniedToolNames])];
  }

  const { executor, runContext } = await createUnattendedRunExecutor(params.sessionId, config.workingDirectory);
  const agentLoop = createAgentLoop(config, (event) => { params.onEvent?.(event); }, [], params.sessionId, undefined, executor, runContext);
  await withWakeRunTimeout(() => agentLoop.run(params.wakePrompt), {
    roleId: params.roleId,
    sessionId: params.sessionId,
    phase: 'wake-run',
    timeoutMs: params.timeoutMs,
    cancel: () => agentLoop.cancel(),
  });
}

// advance → goal run（P4 合流，内部文档 §3.2）
/** advance goal run 的初始 prompt（goal 本体经 goalContract 注入，这里只下达任务指令） */
function buildAdvanceGoalPrompt(proposal: AdvanceGoalProposal): string {
  return [
    `你之前巡检产物时判定需要多步推进，现进入 goal 模式正式执行这个目标：`,
    proposal.goal,
    '',
    '系统会在你申请完成时独立验证，过不了会要求你继续。请一步步推进直到目标真正达成。',
    ...formatWakeReplyLanguage(getHostUiLocale()),
  ].join('\n');
}

/** 从已持久化的会话事件里读 goal 终态（Electron orchestrator 路径用——事件经 sessionEventService 落库，run 结束后查最后一条 goal_complete）。读不到保守按 aborted。 */
async function readGoalTerminalFromEvents(sessionId: string): Promise<'met' | 'aborted'> {
  try {
    const { getSessionEventService } = await import('../../session/sessionEventService');
    const events = getSessionEventService().getEventsByType(sessionId, 'goal_complete');
    const last = events[events.length - 1];
    const data = last?.eventData as { status?: string; degraded?: boolean } | undefined;
    // 到限放行（degraded）在无人值守场景保守当未达成：没有用户看降级徽标
    // 自行判断产物，把"验证未全过的放行"当全过会让父编排静默吞掉未完成任务。
    return data?.status === 'met' && data?.degraded !== true ? 'met' : 'aborted';
  } catch {
    return 'aborted';
  }
}

/**
 * 发起单 agent goal run（allowSwarm=false，无人值守不扇出；预算用 ADVANCE_GOAL_* 常量）。
 * 双路径（与醒来实例同构）：
 *   - Electron orchestrator：sendMessage 带 goal 选项 → 终态从落库事件读
 *   - headless CLI loop：config.goalContract + onEvent 捕获 goal_complete.status
 * 无人值守挂死双闸（D3）：墙钟超时（timeoutMs）+ goal_iteration 落 paused（如 anti_spin）
 * 即取消并收场——醒来会话没有用户，paused 的 goal 永远不会被恢复，等下去就是挂死。
 * 防递归：goal run 跑在醒来会话内（origin=role-cadence），其 runFinalizer 的 event 醒来被会话 origin 守卫跳过。
 */
async function launchAdvanceGoalRun(params: {
  sessionId: string;
  roleId: string;
  proposal: AdvanceGoalProposal;
  contextBlock: string | null;
  workspacePath?: string;
  orchestrator?: import('../../agent/agentOrchestrator').AgentOrchestrator;
  taskManager: import('../../task').TaskManager;
  timeoutMs: number;
}): Promise<Pick<RoleWakeResult, 'advanceGoalStatus' | 'advanceGoalPauseReason'>> {
  const goalPrompt = buildAdvanceGoalPrompt(params.proposal);
  // 无 verify → 把 goal 文本作为闸2 软评审条件，保证契约有完成判据（buildGoalContract 要求二选一）
  const goalInput = {
    goal: params.proposal.goal,
    verify: params.proposal.verify,
    review: params.proposal.verify ? undefined : params.proposal.goal,
    budget: SWARM_GOAL.ADVANCE_GOAL_TOKEN_BUDGET,
    maxTurns: SWARM_GOAL.ADVANCE_GOAL_MAX_TURNS,
    allowSwarm: false,
  };

  const wakeTools = await resolveWakeRunToolScope(params.roleId);
  const orchestrator = params.orchestrator;
  if (orchestrator) {
    if (params.workspacePath) params.taskManager.setWorkingDirectory(params.sessionId, params.workspacePath);
    // 与 wakeRole 同口径：goal run 也是无人值守，记无人值守池。
    orchestrator.setExecutionTopology('async_agent');
    try {
      const outcome = await withGoalPauseAbort(
        () => withWakeRunTimeout(() => orchestrator.sendMessage(goalPrompt, undefined, {
          mode: 'normal',
          inputSource: 'automation',
          systemInstructions: [UNATTENDED_TRUST_NOTICE],
          disableAutoAgent: true,
          agentOverrideId: params.roleId,
          turnSystemContext: params.contextBlock ? [params.contextBlock] : undefined,
          goal: goalInput,
          ...(wakeTools.allowedToolNames ? { allowedToolNames: wakeTools.allowedToolNames } : {}),
          ...(wakeTools.deniedToolNames?.length ? { deniedToolNames: wakeTools.deniedToolNames } : {}),
        }), {
          roleId: params.roleId,
          sessionId: params.sessionId,
          phase: 'advance-goal-run',
          timeoutMs: params.timeoutMs,
          cancel: () => orchestrator.cancel(),
          settled: () => params.taskManager.whenAgentEventsSettled(params.sessionId),
        }),
        {
          roleId: params.roleId,
          sessionId: params.sessionId,
          pollIntervalMs: ROLE_PROACTIVITY.WAKE_PAUSE_POLL_MS,
          observePause: () => observeGoalPauseFromEvents(params.sessionId),
          cancel: () => orchestrator.cancel(),
        },
      );
      if (outcome) return abortedWakeGoal(outcome);
    } finally {
      params.taskManager.cleanup(params.sessionId);
    }
    return { advanceGoalStatus: await readGoalTerminalFromEvents(params.sessionId) };
  }

  // headless：CLI loop + goalContract，onEvent 捕获终态与暂停
  const { createCLIAgent } = await import('../../../cli/adapter');
  const { createAgentLoop } = await import('../../../cli/bootstrap');
  const { buildGoalContract } = await import('../../agent/goalModeController');

  const agent = await createCLIAgent({
    ...(params.workspacePath ? { project: params.workspacePath } : {}),
    json: true,
  });
  const config = agent.getConfig();

  config.agentOverride = resolveExplicitAgentOverride(params.roleId) ?? undefined;
  config.systemPrompt = params.contextBlock ?? '';
  config.systemInstructions = [UNATTENDED_TRUST_NOTICE];
  // goal run 同样是无人值守发起。
  config.originKind = 'headless';
  if (wakeTools.allowedToolNames) config.allowedToolNames = wakeTools.allowedToolNames;
  if (wakeTools.deniedToolNames?.length) {
    config.deniedToolNames = [...new Set([...(config.deniedToolNames ?? []), ...wakeTools.deniedToolNames])];
  }
  config.goalContract = buildGoalContract({
    goal: goalInput.goal,
    verifyCommand: goalInput.verify,
    reviewCondition: goalInput.review,
    tokenBudget: goalInput.budget,
    maxTurns: goalInput.maxTurns,
    allowSwarm: false,
  });

  const { executor, runContext } = await createUnattendedRunExecutor(params.sessionId, config.workingDirectory);
  let terminal: 'met' | 'aborted' = 'aborted';
  let pauseObserved: GoalPauseObservation = { paused: false };
  const agentLoop = createAgentLoop(
    config,
    (event) => {
      if (event.type === 'goal_complete') {
        const status = (event.data as { status?: string } | undefined)?.status;
        terminal = status === 'met' ? 'met' : 'aborted';
      }
      if (event.type === 'goal_iteration') {
        const data = event.data as { goalStatus?: string; pauseReason?: string } | undefined;
        if (data?.goalStatus === 'paused') pauseObserved = { paused: true, pauseReason: data.pauseReason };
      }
    },
    [],
    params.sessionId,
    undefined,
    executor,
    runContext,
  );
  const outcome = await withGoalPauseAbort(
    () => withWakeRunTimeout(() => agentLoop.run(goalPrompt), {
      roleId: params.roleId,
      sessionId: params.sessionId,
      phase: 'advance-goal-run',
      timeoutMs: params.timeoutMs,
      cancel: () => agentLoop.cancel(),
    }),
    {
      roleId: params.roleId,
      sessionId: params.sessionId,
      pollIntervalMs: ROLE_PROACTIVITY.WAKE_PAUSE_POLL_MS,
      observePause: () => pauseObserved,
      cancel: () => agentLoop.cancel(),
    },
  );
  return outcome ? abortedWakeGoal(outcome) : { advanceGoalStatus: terminal };
}

/** fire RoleWake hook 事件（observer-only，不影响醒来结果）。
 *  醒来发生在 run 之外，没有现成的 hookManager 实例 → 临时建一个（hook 配置从磁盘加载，醒来低频可接受）。 */
async function fireRoleWakeHook(
  roleId: string,
  trigger: RoleWakeTrigger,
  decision: RoleWakeDecision,
  sessionId: string,
  workingDirectory?: string,
): Promise<void> {
  try {
    const { createHookManager } = await import('../../hooks');
    const hookManager = createHookManager({ workingDirectory: workingDirectory?.trim() || process.cwd() });
    await hookManager.initialize();
    if (!hookManager.hasHooksFor('RoleWake')) return;
    await hookManager.triggerRoleWake({ roleId, trigger, decision, sessionId });
  } catch (err) {
    logger.debug('RoleWake hook unavailable', { error: String(err) });
  }
}
