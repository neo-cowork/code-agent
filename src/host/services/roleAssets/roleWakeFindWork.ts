// ============================================================================
// RoleWakeFindWork — cadence 醒来的「外部增量」巡检与一键工作提议
//
// 履历没有产物时不再静默：用户连了数据源（mail / calendar 等）就改为巡检
// 外部增量（新邮件 / 未来 7 天日程冲突 / 发出超过 STALE_REPLY_DAYS 天没回复的
// 冷线索），让模型给出至多 MAX_PROPOSALS 条 {title,prompt} 提议，原子落盘到
// roles/<roleId>/wake-proposals.json。卡片点击 = 以 prompt 在专家会话开一轮
// 对话（发送/写日历仍走审批）；「先不」= PROPOSAL_DISMISS_DAYS 天内不再重复。
// 发送类工具在 resolveWakeRunToolScope 已排除，这里只约定只读巡检。
// 角色在普通对话里也能用同一个块建议新角色（roleChatProposal.ts），入库与冷却共用本文件。
// ============================================================================
import * as fs from 'fs/promises';
import * as path from 'path';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { formatFirstWeekFindWorkPrompt } from '../../prompts/roleFirstWeekFindWork';
import { createLogger } from '../infra/logger';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { WAKE_CREATE_ROLE_PREFIX, type RoleProactivityConfig, type RoleWakeDecision, type RoleWakeProposal } from '../../../shared/contract/roleAssets';
import { newRoleExampleCopy } from '../../../shared/i18n/roleChatProposal';
import { getRoleWakeProposalsPath, isSafeRoleId } from './roleAssetPaths';
import { listConnectedSourceNames } from './roleFirstWake';
import { isSameRoleWork, readRoleWork, type NewRoleSuggestion } from './roleWorkComparison';
import { formatTopicPreferencePrompt, topicExcludeHits } from './wakeRationale';

const logger = createLogger('RoleWakeFindWork');

/** 提议块标记：模型在回复末尾用 ```wake_proposals JSON 围栏给出提议。 */
export const PROPOSALS_FENCE = '```wake_proposals';
const PROPOSALS_BLOCK_PATTERN = /```wake_proposals\s*([\s\S]*?)```/i;
const TITLE_MAX_CHARS = 80;
const PROMPT_MAX_CHARS = 500;

/** One new-role suggestion as the model should write it, shared by wakes and chats. Only a chat gives a reason. */
export function newRoleExample(locale: keyof typeof newRoleExampleCopy, withReason = false): string {
  const { title, reason, draft } = newRoleExampleCopy[locale];
  return JSON.stringify({ kind: 'create_role', title, ...(withReason ? { reason } : {}), draft });
}

/** wake-proposals.json 落盘形状（dismissed 名单是 host 私有，不出 IPC）。 */
interface WakeProposalsState {
  proposals: RoleWakeProposal[];
  /** Turned-down cards and accepted new roles. draft: the new-role suggestion, kept verbatim for later comparison. */
  dismissed: Array<{ title: string; dismissedAt: string; draft?: NewRoleSuggestion['draft'] }>;
}

// ----------------------------------------------------------------------------
// 提示词段
// ----------------------------------------------------------------------------

interface WakeExternalDeltaInput {
  /** 已连接源名（mail / calendar …），逐个点名让模型去查。 */
  sourceNames: readonly string[];
  /** 履历里有没有产物条目：没有 → 开场改为「巡检外部源」；有 → 顺带巡检。 */
  hasProducts: boolean;
  /** 上次醒来日期（履历行解析出的 yyyy-mm-dd；首次没有）。 */
  lastWakeDate?: string;
  /** 已在用户面前的提议标题（pending + 搁置期内 dismissed），模型不得重复。 */
  avoidTitles: readonly string[];
  config?: RoleProactivityConfig;
}

/** 外部增量巡检段：接在四选一提示词的预算行之后（经 resolveWakeExternalDelta 进 prompt）。 */
function buildWakeExternalDeltaSection(input: WakeExternalDeltaInput): string {
  const lines = input.sourceNames.length === 0 ? [] : [
    input.hasProducts
      ? '外部数据源巡检（用户已连接以下源，用只读工具逐项检查，与产物巡检并行）：'
      : '你的履历里还没有经手过的产物。这次改为巡检用户已连接的外部数据源（用只读工具逐项检查）：',
    `- 已连接源：${input.sourceNames.join('、')}`,
    input.lastWakeDate
      ? `- 上次醒来：${input.lastWakeDate}（重点看此后新到的东西）`
      : '- 上次醒来：无记录（看近期情况即可）',
    '- 新邮件：上次醒来之后新收到的邮件；首次醒来查看近期邮件',
    '- 日程冲突：未来 7 天日历里时间上重叠或安排有问题的日程',
    `- 冷线索：已发出超过 ${ROLE_PROACTIVITY.STALE_REPLY_DAYS} 天还没有收到回复的邮件`,
    '读取规则：某个源读不出来时，必须在回复中点名「未读取：<源名>」，后面跟一句通俗的原因，不许静默跳过，更不许编造它的内容。',
    '措辞规则：给用户看的文字一律用用户的语言、通俗说法；不写工具名、参数名，也不写「注册 / 只读工具」之类的内部解释。',
  ];
  if (input.avoidTitles.length > 0) {
    lines.push(`- 不要重复提议：以下提议已经出现在用户面前（待处理或被搁置），包括同一角色的改名建议：${input.avoidTitles.map((t) => `「${t}」`).join('')}`);
  }
  const english = getHostUiLocale() === 'en';
  lines.push(
    '',
    `有值得处理的工作时，最多给出 ${ROLE_PROACTIVITY.MAX_PROPOSALS} 条提议，放在回复末尾。没有合适提议就省略此块。示例：`,
    PROPOSALS_FENCE,
    english
      ? `[{"title":"Short title","prompt":"A request to draft or plan first"},${newRoleExample('en')}]`
      : `[{"title":"一句话标题","prompt":"以第一人称写给自己的一条委托：从起草或拟定计划开始"},${newRoleExample('zh')}]`,
    '```',
    '提议规则：普通提议只做起草、拟计划或整理。发送或改写外部数据必须等用户确认。',
    english
      ? 'Only suggest create_role for recurring work outside your specialty that needs a long-term owner. Write the title, name, responsibilities and initialRoutine in English. Do not create a role or schedule anything.'
      : '只有看到反复出现、超出自己专长且值得长期交给专人的工作时，才给出 create_role 提议。name、responsibilities 和 initialRoutine 都用用户的语言填写。只提出建议，不创建角色或设置日程。',
  );
  return lines.join('\n');
}

// ----------------------------------------------------------------------------
// 解析与落盘
// ----------------------------------------------------------------------------

/** What a reply suggests. `reason` is the sentence for the chat reply itself. The card and the store do without it. */
type SuggestedProposal = RoleWakeProposal & { reason?: string };

/** 解析提议块：坏 JSON / 无围栏 / 非数组 → 空表（不重试不重发）；按待处理、驳回记录与排除话题过滤。 */
function parseWakeProposals(input: {
  finalOutput: string;
  pending: readonly RoleWakeProposal[];
  dismissed: WakeProposalsState['dismissed'];
  config?: RoleProactivityConfig;
  newRolesOnly?: boolean;
}): SuggestedProposal[] {
  const block = input.finalOutput.match(PROPOSALS_BLOCK_PATTERN)?.[1];
  if (!block?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(block);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set([...input.pending, ...input.dismissed].map((entry) => entry.title.trim()));
  const knownRoles = [
    ...input.pending.flatMap((entry) => (entry.kind === 'create_role' ? [knownRole(entry, false)] : [])),
    ...input.dismissed.flatMap(({ title, draft }) => (draft ? [knownRole({ title, draft }, true)] : [])),
  ];
  const proposals: SuggestedProposal[] = [];
  for (const item of parsed as unknown[]) {
    if (proposals.length >= ROLE_PROACTIVITY.MAX_PROPOSALS) break;
    const proposal = readProposal(item);
    if (!proposal || seen.has(proposal.title)) continue;
    if (input.newRolesOnly && proposal.kind !== 'create_role') continue;
    const details = proposal.kind === 'create_role'
      ? [...Object.values(proposal.draft), proposal.reason].join('\n')
      : proposal.prompt;
    if (topicExcludeHits(`${proposal.title}\n${details}`, input.config?.topicsExclude)) continue;
    if (proposal.kind === 'create_role') {
      const role = knownRole(proposal, false);
      const known = knownRoles.find((entry) => isKnownRole(role, entry));
      if (known) {
        logger.info('New-role suggestion skipped', { title: proposal.title, reason: known.dismissed ? 'dismissed' : 'pending' });
        continue;
      }
      knownRoles.push(role);
    }
    seen.add(proposal.title);
    proposals.push(proposal);
  }
  return proposals;
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max).trim() : '';
}

function readProposal(value: unknown): SuggestedProposal | undefined {
  if (!value || typeof value !== 'object') return;
  const item = value as { title?: unknown; kind?: unknown; prompt?: unknown; reason?: unknown; draft?: unknown };
  const title = boundedText(item.title, TITLE_MAX_CHARS);
  if (!title) return;
  // Models sometimes leave out `kind`. A draft with no prompt can only be a new role.
  if (item.kind === 'create_role' || (item.kind === undefined && item.prompt === undefined && item.draft !== undefined)) {
    if (!item.draft || typeof item.draft !== 'object') return;
    const draft = item.draft as Record<string, unknown>;
    const name = boundedText(draft.name, TITLE_MAX_CHARS);
    const responsibilities = boundedText(draft.responsibilities, PROMPT_MAX_CHARS);
    const initialRoutine = boundedText(draft.initialRoutine, PROMPT_MAX_CHARS);
    if (!isSafeRoleId(name) || !responsibilities || !initialRoutine) return;
    const reason = boundedText(item.reason, PROMPT_MAX_CHARS);
    return { kind: 'create_role', title, ...(reason ? { reason } : {}), draft: { name, responsibilities, initialRoutine } };
  }
  if (item.kind !== undefined) return;
  const prompt = boundedText(item.prompt, PROMPT_MAX_CHARS);
  if (prompt) return { title, prompt };
}

function normalizeTopic(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

interface KnownRole {
  labels: string[];
  work: ReturnType<typeof readRoleWork>;
  dismissed: boolean;
}

function knownRole({ title, draft }: NewRoleSuggestion, dismissed: boolean): KnownRole {
  const name = normalizeTopic(draft.name).replace(/(?:role|assistant|specialist|专员|角色|助手|助理)$/u, '');
  return { labels: [normalizeTopic(title), name].filter(Boolean), work: readRoleWork({ title, draft }), dismissed };
}

/** The one check for pending cards, dismissals and repeats within a single wake. */
function isKnownRole(candidate: KnownRole, known: KnownRole): boolean {
  return candidate.labels.some((label) => known.labels.includes(label))
    || isSameRoleWork(candidate.work, known.work, known.dismissed);
}

async function readWakeProposalsState(roleId: string): Promise<WakeProposalsState> {
  try {
    const parsed = JSON.parse(await fs.readFile(getRoleWakeProposalsPath(roleId), 'utf-8')) as Partial<WakeProposalsState>;
    return {
      proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
      dismissed: Array.isArray(parsed.dismissed) ? parsed.dismissed : [],
    };
  } catch {
    return { proposals: [], dismissed: [] };
  }
}

/** 临时文件序号：与首次醒来并发写同一角色时避免 temp 名相撞。 */
let tempFileSeq = 0;

/** 原子写：temp + rename，读方永远看不到半个 JSON（与 first-wake 同款）。 */
async function writeWakeProposalsState(roleId: string, state: WakeProposalsState): Promise<void> {
  const filePath = getRoleWakeProposalsPath(roleId);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${++tempFileSeq}`;
  await fs.writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf-8');
  await fs.rename(tempPath, filePath);
}

// Serialize read-modify-write operations so a concurrent wake cannot overwrite a dismissal.
const pendingWrites = new Map<string, Promise<unknown>>();

async function updateProposals<T>(roleId: string, update: (state: WakeProposalsState) => Promise<T>): Promise<T> {
  const previous = pendingWrites.get(roleId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => update(await readWakeProposalsState(roleId)));
  pendingWrites.set(roleId, next);
  try {
    return await next;
  } finally {
    if (pendingWrites.get(roleId) === next) pendingWrites.delete(roleId);
  }
}

function settledEntry(proposal: RoleWakeProposal): WakeProposalsState['dismissed'][number] {
  return {
    title: proposal.title,
    dismissedAt: new Date().toISOString(),
    ...(proposal.kind === 'create_role' ? { draft: proposal.draft } : {}),
  };
}

function activeDismissals(state: WakeProposalsState, now = Date.now()): WakeProposalsState['dismissed'] {
  const cutoff = now - ROLE_PROACTIVITY.PROPOSAL_DISMISS_DAYS * 24 * 60 * 60 * 1000;
  return state.dismissed.filter((entry) => Date.parse(entry.dismissedAt) > cutoff);
}

function activeAvoidTitles(state: WakeProposalsState): string[] {
  return [...state.proposals, ...activeDismissals(state)].map((entry) => entry.title);
}

// ----------------------------------------------------------------------------
// wakeRole 接线（提示词段解析 + 跑后落盘）
// ----------------------------------------------------------------------------

export interface ResolvedWakeExternalDelta {
  /** Omitted when there are no sources or products to inspect. */
  section?: string;
  sourceNames: readonly string[];
}

/** cadence wakes can propose work from connected sources or existing product history. */
export async function resolveWakeExternalDelta(input: {
  roleId: string;
  hasProducts: boolean;
  lastWakeDate?: string;
  config?: RoleProactivityConfig;
  /** 显式给定源名单（脚本回放/测试注入）；缺省查能力中心。 */
  sourceNames?: readonly string[];
  /** 角色声明了工具时的醒来可用工具名；只列角色真能读的 native 源（缺省 = 角色没声明工具，列全部）。 */
  roleToolNames?: readonly string[];
}): Promise<ResolvedWakeExternalDelta> {
  const sourceNames: readonly string[] = input.sourceNames ?? (await listConnectedSourceNames(input.roleToolNames));
  if (sourceNames.length === 0 && !input.hasProducts) return { sourceNames };
  const state = await readWakeProposalsState(input.roleId);
  return {
    sourceNames,
    section: buildWakeExternalDeltaSection({
      sourceNames,
      hasProducts: input.hasProducts,
      ...(input.lastWakeDate ? { lastWakeDate: input.lastWakeDate } : {}),
      avoidTitles: activeAvoidTitles(state),
      ...(input.config ? { config: input.config } : {}),
    }),
  };
}

export async function buildFirstWeekFindWorkPrompt(roleId: string, config: RoleProactivityConfig): Promise<string> {
  const avoidTitles = activeAvoidTitles(await readWakeProposalsState(roleId));
  return formatFirstWeekFindWorkPrompt(formatTopicPreferencePrompt(config), avoidTitles, getHostUiLocale());
}

/** Titles a chat should not suggest again. Null means the role has no room for another card. */
export async function readChatAvoidTitles(roleId: string): Promise<string[] | null> {
  const state = await readWakeProposalsState(roleId);
  return state.proposals.length < ROLE_PROACTIVITY.MAX_PROPOSALS ? activeAvoidTitles(state) : null;
}

interface ProposalReply {
  roleId: string;
  finalOutput: string;
  config?: RoleProactivityConfig;
  /** A chat only suggests roles. The user is already there to ask for ordinary work. */
  newRolesOnly?: boolean;
}

/** What a reply suggests that the user has not seen, accepted or dismissed, up to the number of free places. */
function newProposals(input: ProposalReply, state: WakeProposalsState): SuggestedProposal[] {
  const parsed = parseWakeProposals({
    finalOutput: input.finalOutput,
    pending: state.proposals,
    dismissed: activeDismissals(state),
    ...(input.config ? { config: input.config } : {}),
    ...(input.newRolesOnly ? { newRolesOnly: true } : {}),
  });
  return parsed.slice(0, Math.max(0, ROLE_PROACTIVITY.MAX_PROPOSALS - state.proposals.length));
}

/** The cards this reply would add if it were stored now. */
export async function previewWakeProposals(input: ProposalReply): Promise<SuggestedProposal[]> {
  return isSafeRoleId(input.roleId) ? updateProposals(input.roleId, async (state) => newProposals(input, state)) : [];
}

/** 醒来或对话跑完后：解析提议块并落盘（与决策无关；无块/坏块不动现有 pending）。返回入库条数。 */
export async function storeWakeProposalsFromWake(input: ProposalReply): Promise<number> {
  if (!isSafeRoleId(input.roleId)) return 0;
  return updateProposals(input.roleId, async (state) => {
    const added = newProposals(input, state);
    if (added.length === 0) return 0;
    logger.info('Wake proposals stored', { roleId: input.roleId, stored: added.length });
    const createdAt = new Date().toISOString();
    state.proposals.push(...added.map(({ reason: _reason, ...card }) => ({ ...card, createdAt })));
    await writeWakeProposalsState(input.roleId, state);
    return added.length;
  });
}

/** 履历行（`- yyyy-mm-dd | 主动巡检…`）里解析最近一次醒来日期；没有则 undefined。 */
export function lastWakeDateFromHistory(historyLines: readonly string[]): string | undefined {
  for (const line of [...historyLines].reverse()) {
    if (!line.includes(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX)) continue;
    const date = line.match(/^-\s(\d{4}-\d{2}-\d{2})\b/)?.[1];
    return date;
  }
  return undefined;
}

/** 外部增量巡检时：所有已连接源都被点名「未读取」→ 纠正 silence 为 report（点名故障，不许静默）。 */
export function correctDecisionForUnreadableSources(input: {
  decision: RoleWakeDecision;
  finalOutput: string;
  sourceNames: readonly string[];
  roleId: string;
}): 'report' | typeof input.decision {
  if (input.decision === 'silence' && allConnectedSourcesUnreadable(input.finalOutput, input.sourceNames)) {
    logger.info('Wake forced to report: all connected sources unreadable', { roleId: input.roleId });
    return 'report';
  }
  return input.decision;
}

function allConnectedSourcesUnreadable(finalOutput: string, sourceNames: readonly string[]): boolean {
  if (sourceNames.length === 0) return false;
  const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return sourceNames.every((name) => new RegExp(`(?:未读取[:：]|Not read:)\\s*${escape(name)}`, 'i').test(finalOutput));
}

// ----------------------------------------------------------------------------
// IPC 面（list / accept / dismiss）
// ----------------------------------------------------------------------------

/** pending 提议快照（卡片渲染用；超过 MAX_PROPOSALS 的存量不展示）。 */
export async function listWakeProposals(roleId: string): Promise<RoleWakeProposal[]> {
  if (!isSafeRoleId(roleId)) return [];
  const state = await readWakeProposalsState(roleId);
  return state.proposals.slice(0, ROLE_PROACTIVITY.MAX_PROPOSALS);
}

/** 点卡：返回 prompt 并从 pending 移除（卡片消失；会话内发送仍走审批）。 */
export async function acceptWakeProposal(roleId: string, title: string): Promise<{ prompt: string } | null> {
  const trimmed = title.trim();
  if (!isSafeRoleId(roleId) || !trimmed) return null;
  return updateProposals(roleId, async (state) => {
    const found = state.proposals.find((p) => p.title === trimmed);
    if (!found) return null;
    state.proposals = state.proposals.filter((p) => p !== found);
    // An accepted role is settled too. Without this the same chat would suggest it again next turn.
    if (found.kind === 'create_role') state.dismissed.push(settledEntry(found));
    await writeWakeProposalsState(roleId, state);
    if (found.kind === 'create_role') {
      return {
        prompt: `${WAKE_CREATE_ROLE_PREFIX}${JSON.stringify(found.draft, null, 2)}`,
      };
    }
    return { prompt: found.prompt };
  });
}

/** 「先不」：移出 pending 并记入 dismissed（PROPOSAL_DISMISS_DAYS 天内不再重复出现）。 */
export async function dismissWakeProposal(roleId: string, title: string): Promise<{ success: boolean }> {
  const trimmed = title.trim();
  if (!isSafeRoleId(roleId) || !trimmed) return { success: false };
  return updateProposals(roleId, async (state) => {
    const found = state.proposals.find((p) => p.title === trimmed);
    if (!found) {
      logger.info('Wake proposal dismiss missed (not pending)', { roleId, title: trimmed });
      return { success: false };
    }
    state.proposals = state.proposals.filter((p) => p !== found);
    state.dismissed.push(settledEntry(found));
    await writeWakeProposalsState(roleId, state);
    return { success: true };
  });
}
