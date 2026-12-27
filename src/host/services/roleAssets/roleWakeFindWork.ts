// ============================================================================
// RoleWakeFindWork — cadence 醒来的「外部增量」巡检与一键工作提议
//
// 履历没有产物时不再静默：用户连了数据源（mail / calendar 等）就改为巡检
// 外部增量（新邮件 / 未来 7 天日程冲突 / 发出超过 STALE_REPLY_DAYS 天没回复的
// 冷线索），让模型给出至多 MAX_PROPOSALS 条 {title,prompt} 提议，原子落盘到
// roles/<roleId>/wake-proposals.json。卡片点击 = 以 prompt 在专家会话开一轮
// 对话（发送/写日历仍走审批）；「先不」= PROPOSAL_DISMISS_DAYS 天内不再重复。
// 发送类工具在 resolveWakeRunToolScope 已排除，这里只约定只读巡检。
// ============================================================================
import * as fs from 'fs/promises';
import * as path from 'path';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { formatFirstWeekFindWorkPrompt } from '../../prompts/roleFirstWeekFindWork';
import { createLogger } from '../infra/logger';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { WAKE_CREATE_ROLE_PREFIX, type RoleProactivityConfig, type RoleWakeDecision, type RoleWakeProposal } from '../../../shared/contract/roleAssets';
import { getRoleWakeProposalsPath, isSafeRoleId } from './roleAssetPaths';
import { listConnectedSourceNames } from './roleFirstWake';
import { formatTopicPreferencePrompt, topicExcludeHits } from './wakeRationale';

const logger = createLogger('RoleWakeFindWork');

/** 提议块标记：模型在回复末尾用 ```wake_proposals JSON 围栏给出提议。 */
const PROPOSALS_BLOCK_PATTERN = /```wake_proposals\s*([\s\S]*?)```/i;
const TITLE_MAX_CHARS = 80;
const PROMPT_MAX_CHARS = 500;

/** wake-proposals.json 落盘形状（dismissed 名单是 host 私有，不出 IPC）。 */
interface WakeProposalsState {
  proposals: RoleWakeProposal[];
  dismissed: Array<{ title: string; dismissedAt: string; roleKeys?: string[] }>;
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
    '```wake_proposals',
    english
      ? '[{"title":"Short title","prompt":"A request to draft or plan first"},{"kind":"create_role","title":"Create a supplier liaison","draft":{"name":"Supplier liaison","responsibilities":"Track quotes and delivery commitments","initialRoutine":"Review outstanding quotes weekly and draft a follow-up list"}}]'
      : '[{"title":"一句话标题","prompt":"以第一人称写给自己的一条委托：从起草或拟定计划开始"},{"kind":"create_role","title":"设立供应商跟进专员","draft":{"name":"供应商跟进专员","responsibilities":"跟踪报价和交付承诺","initialRoutine":"每周检查待回复报价，起草跟进清单"}}]',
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

/** 解析提议块：坏 JSON / 无围栏 / 非数组 → 空表（不重试不重发）；按待处理、驳回记录与排除话题过滤。 */
function parseWakeProposals(input: {
  finalOutput: string;
  pending: readonly RoleWakeProposal[];
  dismissed: WakeProposalsState['dismissed'];
  config?: RoleProactivityConfig;
}): RoleWakeProposal[] {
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
  const seenRoleKeys = new Set(input.pending.flatMap(roleKeys));
  const seenWork: RoleWork[] = [];
  for (const proposal of input.pending) {
    if (proposal.kind === 'create_role') {
      seenWork.push(roleWork(proposal.title, proposal.draft.responsibilities, proposal.draft.initialRoutine));
    }
  }
  for (const { title, roleKeys: keys } of input.dismissed) {
    keys?.forEach((key) => seenRoleKeys.add(key));
    const work = dismissedWork(title, keys ?? []);
    if (work) seenWork.push(work);
  }
  const proposals: RoleWakeProposal[] = [];
  for (const item of parsed as unknown[]) {
    if (proposals.length >= ROLE_PROACTIVITY.MAX_PROPOSALS) break;
    const proposal = readProposal(item);
    if (!proposal || seen.has(proposal.title)) continue;
    const details = proposal.kind === 'create_role'
      ? Object.values(proposal.draft).join('\n')
      : proposal.prompt;
    if (topicExcludeHits(`${proposal.title}\n${details}`, input.config?.topicsExclude)) continue;
    if (proposal.kind === 'create_role') {
      const keys = roleKeys(proposal);
      const work = roleWork(proposal.title, proposal.draft.responsibilities, proposal.draft.initialRoutine);
      if (keys.some((key) => (!key.includes('|') || work.terms.size > 0) && seenRoleKeys.has(key))) continue;
      if (seenWork.some((previous) => sameRoleWork(work, previous))) continue;
      keys.forEach((key) => seenRoleKeys.add(key));
      seenWork.push(work);
    }
    seen.add(proposal.title);
    proposals.push(proposal);
  }
  return proposals;
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max).trim() : '';
}

function readProposal(value: unknown): RoleWakeProposal | undefined {
  if (!value || typeof value !== 'object') return;
  const item = value as { title?: unknown; kind?: unknown; prompt?: unknown; draft?: unknown };
  const title = boundedText(item.title, TITLE_MAX_CHARS);
  if (!title) return;
  if (item.kind === 'create_role') {
    if (!item.draft || typeof item.draft !== 'object') return;
    const draft = item.draft as Record<string, unknown>;
    const name = boundedText(draft.name, TITLE_MAX_CHARS);
    const responsibilities = boundedText(draft.responsibilities, PROMPT_MAX_CHARS);
    const initialRoutine = boundedText(draft.initialRoutine, PROMPT_MAX_CHARS);
    if (!isSafeRoleId(name) || !responsibilities || !initialRoutine) return;
    return { kind: 'create_role', title, draft: { name, responsibilities, initialRoutine } };
  }
  if (item.kind !== undefined) return;
  const prompt = boundedText(item.prompt, PROMPT_MAX_CHARS);
  if (prompt) return { title, prompt };
}

function normalizeTopic(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function roleKeys(proposal: RoleWakeProposal): string[] {
  if (proposal.kind !== 'create_role') return [];
  const { name, responsibilities, initialRoutine } = proposal.draft;
  const topic = normalizeTopic(name).replace(/(?:role|assistant|specialist|专员|角色|助手|助理)$/u, '');
  return [
    normalizeTopic(proposal.title),
    topic,
    [responsibilities, initialRoutine].map(normalizeTopic).join('|'),
  ].filter((key) => /[\p{L}\p{N}]/u.test(key));
}

// Calendar tokens are independent of position, so "Fri mornings", "on Friday"
// and "every Friday at 9 AM" leave the same work. Keep clocks out of the
// segmenter, which otherwise splits the parts of a time into ordinary numbers.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const weekday = /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b/gu;
const dayPart = /\b(?:morning|afternoon|evening|night|noon|midday|midnight|dawn|dusk|lunchtime)s?\b/gu;
const frequency = /\b(?:daily|weekly|monthly|quarterly|yearly|annually|hourly|every(?:day)?|each|once|twice|per|basis|(?:weekday|weekend|workday|day|week|month|quarter|year|hour)s?)\b/gu;
const clock = /\b\d{1,2}(?::\d{2}(?::\d{2})?(?:\s*[ap]\.?m)?|\s*[ap]\.?m)\b\.?/gu;
const chineseSchedule = /(?:每个?)?(?:周|星期|礼拜)[一二三四五六日天末1-7]|每个?(?:工作日|周|星期|礼拜|天|日|月|年|季度|小时|早|晚)|凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|夜间|晚间/gu;
const chineseClock = /[零〇一二两三四五六七八九十\d]{1,3}[点时](?:钟|半|[零〇一二三四五六七八九十\d]{1,3}分?)?/gu;

function stripSchedule(text: string): string {
  return text.replace(weekday, ' ').replace(dayPart, ' ').replace(frequency, ' ')
    .replace(clock, ' ').replace(/\bat\s+\d{1,2}\b/gu, ' ')
    .replace(chineseSchedule, ' ').replace(chineseClock, ' ');
}

const connectors = new Set('the and or for of to with on at by in from during before after'.split(' '));
const actions = /^(?:track|review|check|monitor|follow|handle|manage|audit|verify|inspect|screen|oversee)(?:s|ed|ing)?$|^(?:up|followup|检查|核对|跟踪|追踪|核查|审核|复核|跟进|监控|负责|处理|管理)$/u;
const roles = /^(?:role|owner|assistant|specialist|manager|coordinator|reviewer|analyst|agent|auditor)s?$|^(?:专员|角色|助手|助理|负责人|人员)$/u;

function workField(text: string) {
  const work = stripSchedule(text.normalize('NFKC').toLowerCase());
  const words = Array.from(segmenter.segment(work))
    .filter(({ isWordLike, segment }) => isWordLike && segment.length > 1 && !connectors.has(segment))
    .map(({ segment }) => segment);
  // "Reviews invoices" starts with a verb. After a predicate, an ambiguous
  // plural can be the object instead ("monitor reviews", "track checks").
  const predicate = words.findIndex((word) => actions.test(word));
  const objects = new Set(words.filter((word, index) => {
    if (roles.test(word)) return false;
    if (!actions.test(word)) return true;
    return predicate >= 0 && index > predicate && word.endsWith('s');
  }));
  // Field equality retains the action. Generic instructions alone identify no job.
  return { text: objects.size ? words.join(' ') : '', objects };
}

function roleWork(title: string, responsibilities: string, initialRoutine: string, dismissed = false) {
  const duties = workField(responsibilities);
  const routine = workField(initialRoutine);
  const terms = new Set([...duties.objects, ...routine.objects]);
  // A title and a concrete routine can explicitly identify a separate job
  // ("Refund checks" / "Check refunds") despite mentioning invoices as context.
  const [object] = routine.objects;
  const titleObjects = workField(title).objects;
  const [subject] = titleObjects;
  const focus = titleObjects.size === 1 && routine.objects.size === 1 && !duties.objects.has(object)
    && (subject === object || subject + 's' === object) ? object : undefined;
  return { duties, routine, terms, focus, dismissed };
}

type RoleWork = ReturnType<typeof roleWork>;

function dismissedWork(title: string, keys: readonly string[]): RoleWork | undefined {
  // Existing records hold a compact pair and then the original text. Use the
  // compact duty to distinguish the field boundary from pipes in the duty.
  const [compact, original] = keys.filter((key) => key.includes('|'));
  if (!original) return; // Compact-only entries still participate in exact matching.
  const [duty] = compact.split('|');
  for (let i = original.indexOf('|'); i >= 0; i = original.indexOf('|', i + 1)) {
    const responsibilities = original.slice(0, i);
    if (normalizeTopic(responsibilities) === duty) {
      return roleWork(title, responsibilities, original.slice(i + 1), true);
    }
  }
}

function sameRoleWork(candidate: RoleWork, previous: RoleWork): boolean {
  // A dismissal applies to either unchanged field. Pending cards can share
  // a duty (e.g. invoice tracking) while dealing with distinct routines.
  if (previous.dismissed && candidate.routine.text && candidate.routine.text === previous.routine.text) return true;
  const sameDuty = previous.dismissed && candidate.duties.text !== '' && candidate.duties.text === previous.duties.text;
  if (sameDuty && candidate.routine.text && previous.routine.text) return true;
  const smaller = Math.min(candidate.terms.size, previous.terms.size);
  if (!smaller) return false;
  // One shared duty can be incidental when the other title and routine
  // independently name a different job. Preserve that distinction for
  // an implicit routine or a rewritten duty (invoice tracking vs refunds).
  if (smaller === 1 && ((candidate.focus && !previous.terms.has(candidate.focus))
    || (previous.focus && !candidate.terms.has(previous.focus)))) return false;
  if (sameDuty) return true;
  const common = [...candidate.terms].filter((term) => previous.terms.has(term)).length;
  if (smaller < 3) return common === smaller;
  return common >= 3 && 2 * common >= smaller;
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

/** 醒来跑完后：解析提议块并落盘（与决策无关；无块/坏块不动现有 pending）。返回入库条数。 */
export async function storeWakeProposalsFromWake(input: {
  roleId: string;
  finalOutput: string;
  config?: RoleProactivityConfig;
}): Promise<number> {
  if (!isSafeRoleId(input.roleId)) return 0;
  return updateProposals(input.roleId, async (state) => {
    const parsed = parseWakeProposals({
      finalOutput: input.finalOutput,
      pending: state.proposals,
      dismissed: activeDismissals(state),
      ...(input.config ? { config: input.config } : {}),
    });
    const added = parsed.slice(0, Math.max(0, ROLE_PROACTIVITY.MAX_PROPOSALS - state.proposals.length));
    if (added.length === 0) return 0;
    logger.info('Wake proposals stored', { roleId: input.roleId, stored: added.length });
    const createdAt = new Date().toISOString();
    state.proposals.push(...added.map((p) => ({ ...p, createdAt })));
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
  return sourceNames.every((name) => new RegExp(`未读取[:：]\\s*${escape(name)}`).test(finalOutput));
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
    state.dismissed.push({
      title: found.title,
      dismissedAt: new Date().toISOString(),
      ...(found.kind === 'create_role' ? { roleKeys: [...roleKeys(found), found.draft.responsibilities + '|' + found.draft.initialRoutine] } : {}),
    });
    await writeWakeProposalsState(roleId, state);
    return { success: true };
  });
}
