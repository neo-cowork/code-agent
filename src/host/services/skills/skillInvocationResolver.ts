import { WAKE_CREATE_ROLE_PREFIX } from '../../../shared/contract/roleAssets';
import type {
  ParsedSkill,
  SkillContextModifier,
} from '../../../shared/contract/agentSkill';
import type { WorkbenchToolScope } from '../../../shared/contract/conversationEnvelope';
import { getSkillDiscoveryService } from './skillDiscoveryService';
import { loadSkillContent } from './skillLoader';
import { hasOfficialSkillSections } from '../../security/skillOfficialSectionGuard';
import { renderSkillContent } from './skillRenderer';
import { hasSkillExecutor, runRegisteredSkillExecutor } from './skillExecutorRegistry';
import { createLogger } from '../infra/logger';
import { isBashToolName } from '../../tools/toolNames';

const logger = createLogger('SkillInvocationResolver');

const BUILTIN_BASH_SCRATCH_GUIDANCE =
  '\n\nScratch files: put helper scripts and intermediate files in `./.work/` under the working folder, never in `/tmp` or `$TMPDIR`; save only the requested file outside `./.work/`, at the path the request gives: a bare file name means directly in the working folder. '
  + 'A folder the skill names for its own working files (for example `slide-deck/<topic>/`) holds intermediate files only. '
  + 'If you hand the work to another agent, pass these rules on and check the requested file at that path yourself before reporting completion.';

// 真实跑出来的英文会话：正文是英文，文件链接写成“打开 region-summary.xlsx”，步骤清单是中文还夹着工具名。
// 技能正文是中文，这一句用英文写在最后。
const BUILTIN_USER_LANGUAGE_GUIDANCE =
  '\n\nLanguage: write the closing reply, the label of a file link and every step title in the language of the user\'s request '
  + '(for an English request `[Open report.xlsx](!open:report.xlsx)`), and leave tool names and script output out of them.';

// 真实跑出来的中文 /research-brief-and-split 会话：回复写“三处已修正后保存”，实际只保存过一次，文件里三处都没有改。
const BUILTIN_TRUTHFUL_REPLY_GUIDANCE =
  '\n\nClosing reply: describe the file as it is saved now. If you find something to correct, save the correction with a tool before you reply; '
  + 'never write that something was corrected when no tool call saved that change. '
  // 同一个技能的另一次会话：brief 引了“旧表还有失败就往后推”，回复却写后推的条件“两份材料都没有”。
  + 'Before you write that something is missing or undecided, look it up in the saved file and its sources: '
  + 'state any condition, date or owner they give, and call only the detail that is really absent missing. '
  + 'When the file lists several open items, name them all or say how many there are; never present one of them as the only one.';

// 真实跑出来的两份英文成品：纪要把“某天验证完再做”的待办截止标成来源未定；brief 把“某日前”当成“某日当天”，误报日期冲突。
const BUILTIN_SOURCE_TIMING_GUIDANCE =
  '\n\nTiming from the sources, in the file and in the reply: timing tied to an event ("after the check passes", "once the draft is signed") is stated timing. '
  + 'Write it in the source\'s own terms, never as missing, and never as a date or clock time the source does not give; if only the exact time is open, say only that. '
  + 'When the source gives a day and an event together ("on Friday, once it is signed"), keep both wherever you give the time, in a table cell, a list or the reply. '
  // 英文把“某日前”写成 by，当天也算进去了，比原文松。旧例子里写的就是 by。
  + 'Keep the qualifier of every date or day (before, by, on, after, not until, no later than, tentatively): "before the 8th" is a limit, not "on the 8th", and not "by the 8th" either, because that lets the 8th itself count; '
  + 'write "by" or "no later than" only when the source includes the day. "Not until the 8th" is the earliest day, never "by the 8th". '
  // 演示稿页面写的是“某日前”，回复缩成“某人 12/8”，还把两个人的待办说成了两个前置条件。
  + 'Shortening keeps it too: in parentheses, a heading or a one-line summary write "Lee: before the 8th", never "Lee (the 8th)", "Lee 12/8" or "Lee: by the 8th". '
  + 'When you mention conditions or prerequisites, name the ones the source gives; what follows "two prerequisites" is those two, each with the completion date the source gives that condition itself, or "no completion date given". '
  + 'A related task is not the condition ("draft written" is not "draft approved"): an owner\'s task and its day go in their own sentence, and that day is never the date, limit or progress of the condition. '
  + 'Add no qualifier the source does not have: a task the source puts on a day, with no limit word, is written "Friday: send the draft" or "send the draft on Friday", and writing "by Friday" is an error. '
  + 'Report a date conflict only when no date can satisfy both statements, or when a source contradicts itself; a planned day that falls before a deadline agrees with that deadline. '
  // 一份简报拿“暂定哪天上线”当成发通知的日子，和计划发通知的那天比，又比出一个假冲突；另两份把条件扩到了材料没说的步骤。
  + 'A date belongs only to the event the source gives it to: "launch tentatively on the 9th, print the badges once the list is final" dates the launch and gives the badges no date, so badges planned for the 8th fit it. '
  + 'Compare two dates only when both are dates of the same event; a condition without a date has no day to clash with. A condition works the same way: it holds only for the step the source ties it to, and in risks, implications and next steps write that one step decides, gates or waits for another only where the source says so, quoting it and using its name for the step. '
  // 旧例子写“条件能在那天之前满足就算一致”，等于叫模型替条件找日子，它就把两个人待办的日子当成了条件的日子。
  + 'Something planned for a day that also waits for X ("send on Friday", "send once X is done") is neither a conflict nor a promise: write both, and say it goes ahead that day only if X is done. '
  + 'If the source gives X no completion date, say so and stop there; do not work out whether X will be done in time. Only when the source itself puts X after that day is it a conflict. '
  + 'People own only what the source gives them: taking a task does not make someone the follow-up owner of a related open issue, and raising, proposing or discussing something does not make someone its decision maker or follow-up owner. '
  + 'Keep the assignments the source does make; where it names nobody for that role, write "not assigned" in the table, the pending list and the reply. '
  + 'Owners and deadlines the sources really do not give are still marked as pending; something postponed without a new date has a pending date too, listed with the condition for postponing it. Real conflicts are still reported, '
  + 'and when the sources do not say whether two events are the same one, say that and stop there, without calling it a conflict or an inconsistency and without working out what would follow if they were the same. '
  // 收紧上一句时矫枉过正：同一个人同一项工作的两个日期对不上，也被写成“没说是不是同一件”。
  + 'That last case is only for events the sources name differently: two statements about the same person doing the same work are about one task, and if no date fits both, that is a conflict you report, quoting both.';

/** 技能的 allowed-tools 里两种写法都有。 */
const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'write_file']);

const NAME_PATTERN = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;
const DIRECT_SLASH_PATTERN = /^\s*\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?\s*$/i;
const URL_LIKE_SLASH_PATTERN = /https?:\/\/|\b[\w.-]+\.[a-z]{2,}\//i;
const ALIAS_SPLIT_PATTERN = /[,，、;；|/\n]/;
const CJK_PATTERN = /[\u3400-\u9fff]/;
// 只从「用户会原话说出来」的句式取别名，不从「场景描述」句式取。
// 「当用户提到/说 X」→ X 是用户会打出来的词（产品名、术语：龙虾 / OpenClaw / 收口）。
// 「当用户需要 X」「适用于 X」「Use when X」→ X 是场景里的动作动词（读取 / 修改 /
// 发消息 / 明天），日常对话天天出现，任意一句话都能把整份 SKILL.md 灌进系统提示
// （N-L8-ATT10：语音派活说「读取」命中 lark-markdown，+1226 token/轮且指令跑偏）。
const DESCRIPTION_TRIGGER_PATTERNS = [
  /(?:当用户(?:明确)?(?:提到|说到|说|询问|问到)|用户(?:提到|说到))([^。.\n]+)/gi,
  /(?:Triggers?)(?:[^:：。.\n]*)[:：]?\s*([^。.\n]+)/gi,
];
// 否定回看窗口：命中「不要/别/禁止/避免」等否定词就跳过该句，避免把反面声明
// （"不要因为用户提到 X 就自动触发"）解析成正面触发别名。
const NEGATION_LOOKBEHIND_CHARS = 15;
const NEGATION_LOOKBEHIND_PATTERN = /(?:不要|不是|别|禁止|避免|无需|不需要|并非|而非)[^。.\n]*$/;
const GENERIC_ALIAS_STOPWORDS = new Set([
  'user',
  'users',
  'when',
  'asks',
  'use',
  'using',
  'need',
  'needs',
  'file',
  'files',
  'code',
  'data',
  'tool',
  'tools',
  'task',
  'tasks',
  '文档',
  '文件',
  '代码',
  '数据',
  '工具',
  '任务',
  '查询',
  '搜索',
  '生成',
  '创建',
  '编辑',
]);

export type SkillInvocationMatchKind = 'slash' | 'inline-slash' | 'chip' | 'alias';
type AliasSource = 'name' | 'frontmatter' | 'metadata' | 'description';

export interface SkillAliasCandidate {
  value: string;
  source: AliasSource;
}

export interface ResolvedSkillInvocation {
  skill: ParsedSkill;
  matchKind: SkillInvocationMatchKind;
  matchedText: string;
  args?: string;
  confidence: number;
  aliases: string[];
  reason: string;
}

export interface SkillInvocationContext {
  block: string;
  hostReply?: string;
  contextModifier: SkillContextModifier;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LATIN_ALIAS_PATTERN_CACHE = new Map<string, RegExp>();

// CJK 别名无天然分词边界，维持子串匹配；纯拉丁别名子串匹配会误伤标识符
// （"page" 命中 "page_size"）和文件扩展名（"docx" 命中 "status.docx"），
// 改用词边界匹配，下划线/数字/点算作词内字符。点必须算进去：常设刷新的
// 目标路径带 .docx，别名命中后 skill 的 allowed-tools 边界会把 DocEdit
// 挡成人工审批，无人值守任务停车等 24h，文件不改、版本不落。
function aliasAppearsInMessage(normalizedMessage: string, normalizedAlias: string): boolean {
  if (!normalizedAlias) return false;
  if (hasCjk(normalizedAlias)) {
    return normalizedMessage.includes(normalizedAlias);
  }
  let pattern = LATIN_ALIAS_PATTERN_CACHE.get(normalizedAlias);
  if (!pattern) {
    // 连字符连着拉丁字符算词内：「neo-drive」里的 neo 不是在叫 neo 技能（11-17 真机误注入）；「neo-项目」仍算
    pattern = new RegExp(`(?<![a-z0-9_.]-?)${escapeRegExp(normalizedAlias)}(?!-?[a-z0-9_])`);
    LATIN_ALIAS_PATTERN_CACHE.set(normalizedAlias, pattern);
  }
  return pattern.test(normalizedMessage);
}

function uniq(values: string[]): string[] {
  return Array.from(new Set(values));
}

function hasCjk(value: string): boolean {
  return CJK_PATTERN.test(value);
}

function normalizeAlias(value: string): string {
  return value
    .replace(/^[\s"'`“”‘’《》「」『』【】([{]+/, '')
    .replace(/[\s"'`“”‘’《》「」『』【】)\]}]+$/, '')
    .trim();
}

function isUsefulAlias(alias: string): boolean {
  const normalized = normalizeText(alias);
  if (!normalized || GENERIC_ALIAS_STOPWORDS.has(normalized)) return false;
  if (hasCjk(alias)) return alias.length >= 2 && alias.length <= 24;
  return normalized.length >= 3 && normalized.length <= 48;
}

function splitAliasField(value: string): string[] {
  return value
    .split(ALIAS_SPLIT_PATTERN)
    .map(normalizeAlias)
    .filter(isUsefulAlias);
}

function expandParentheticalAlias(value: string): string[] {
  const normalized = normalizeAlias(value);
  if (!normalized) return [];
  const aliases = [normalized];
  const match = normalized.match(/^(.+?)\((.+?)\)$/);
  if (match) {
    aliases.push(match[1], match[2]);
    aliases.push(...match[2].split(/\s+/));
  }
  return aliases.map(normalizeAlias).filter(isUsefulAlias);
}

function metadataAliasValues(metadata: ParsedSkill['metadata']): string[] {
  if (!metadata) return [];
  const values: string[] = [];
  for (const key of ['alias', 'aliases', 'keyword', 'keywords', 'trigger', 'triggers', 'trigger-phrases']) {
    const value = metadata[key];
    if (typeof value === 'string') {
      values.push(...splitAliasField(value));
    }
  }
  return values;
}

function descriptionTriggerAliases(description: string): string[] {
  const aliases: string[] = [];
  for (const pattern of DESCRIPTION_TRIGGER_PATTERNS) {
    for (const match of description.matchAll(pattern)) {
      const matchIndex = match.index ?? 0;
      const preceding = description.slice(Math.max(0, matchIndex - NEGATION_LOOKBEHIND_CHARS), matchIndex);
      if (NEGATION_LOOKBEHIND_PATTERN.test(preceding)) continue;
      const segment = match[1] ?? '';
      const firstClause = segment.split(/(?:时|的时候|场景|，|。|\.)/)[0] ?? segment;
      for (const token of firstClause.split(ALIAS_SPLIT_PATTERN)) {
        aliases.push(...expandParentheticalAlias(token));
      }
    }
  }
  return uniq(aliases);
}

export function getSkillInvocationAliases(skill: ParsedSkill, includeName = true): SkillAliasCandidate[] {
  const candidates: SkillAliasCandidate[] = [];

  candidates.push({ value: skill.name, source: 'name' });
  if (skill.name.includes('-')) {
    candidates.push({ value: skill.name.replace(/-/g, ' '), source: 'name' });
  }

  for (const alias of skill.aliases ?? []) {
    const normalized = normalizeAlias(alias);
    if (isUsefulAlias(normalized)) {
      candidates.push({ value: normalized, source: 'frontmatter' });
    }
  }

  for (const alias of metadataAliasValues(skill.metadata)) {
    candidates.push({ value: alias, source: 'metadata' });
  }

  for (const alias of descriptionTriggerAliases(skill.description)) {
    candidates.push({ value: alias, source: 'description' });
  }

  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    // Skip names before deduplication so an author can still opt in to the same phrase.
    if (!includeName && candidate.source === 'name') return false;
    const key = normalizeText(candidate.value);
    if (!isUsefulAlias(candidate.value) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractDirectSlashInvocation(message: string): { command: string; args?: string } | null {
  const match = message.match(DIRECT_SLASH_PATTERN);
  if (!match) return null;
  const command = match[1]?.toLowerCase();
  if (!command || !NAME_PATTERN.test(command)) return null;
  const args = match[2]?.trim();
  return { command, ...(args ? { args } : {}) };
}

function includesInlineSlashSkill(message: string, skillName: string): boolean {
  if (URL_LIKE_SLASH_PATTERN.test(message)) return false;
  // 文件路径里的一段不是命令：「/Users/me/Neo-dev/…」曾被当成用户敲了 /neo，技能说明按「用户明确要求」灌进后台任务。
  // ponytail: 中文目录后直接跟技能名（「/资料/neo」）和「收入/支出，用/neo」字面上分不开，仍按命令算，宁可多认不丢用户敲的命令。
  return new RegExp(`(?<![\\w.~}-])/${escapeRegExp(skillName)}(?![\\w/-]|\\.\\w)`, 'i').test(message);
}

function aliasScore(source: AliasSource, exactWholeMessage: boolean, alias: string): number {
  let score = 0;
  if (source === 'name') score = 0.86;
  if (source === 'frontmatter') score = 0.9;
  if (source === 'metadata') score = 0.88;
  if (source === 'description') score = 0.8;
  if (exactWholeMessage) score += 0.08;
  score += Math.min(alias.length, 24) / 400;
  return Math.min(score, 0.99);
}

export function resolveSkillInvocationFromSkills(
  message: string,
  skills: ParsedSkill[],
  options?: { selectedSkillIds?: string[] },
): ResolvedSkillInvocation | null {
  const userInvocableSkills = skills.filter((skill) => skill.userInvocable);

  const direct = extractDirectSlashInvocation(message);
  if (direct) {
    const skill = userInvocableSkills.find((candidate) => candidate.name === direct.command);
    if (skill) {
      const aliases = getSkillInvocationAliases(skill).map((alias) => alias.value);
      return {
        skill,
        matchKind: 'slash',
        matchedText: `/${skill.name}`,
        args: direct.args,
        confidence: 1,
        aliases,
        reason: 'explicit slash command',
      };
    }
  }

  for (const skill of userInvocableSkills) {
    if (includesInlineSlashSkill(message, skill.name)) {
      const aliases = getSkillInvocationAliases(skill).map((alias) => alias.value);
      return {
        skill,
        matchKind: 'inline-slash',
        matchedText: `/${skill.name}`,
        args: message,
        confidence: 0.96,
        aliases,
        reason: 'inline slash command mention',
      };
    }
  }

  if (options?.selectedSkillIds?.length) {
    for (const rawId of options.selectedSkillIds) {
      const selectedId = normalizeText(rawId);
      if (!selectedId) continue;
      const skill = userInvocableSkills.find((candidate) => candidate.name === selectedId);
      if (skill && hasSkillExecutor(skill.name)) {
        const aliases = getSkillInvocationAliases(skill).map((alias) => alias.value);
        return {
          skill,
          matchKind: 'chip',
          matchedText: skill.name,
          args: message.trim() || undefined,
          confidence: 1,
          aliases,
          reason: 'explicit skill chip selection',
        };
      }
    }
  }

  const normalizedMessage = normalizeText(message);
  const matches: ResolvedSkillInvocation[] = [];
  for (const skill of userInvocableSkills) {
    const authoredAliases = getSkillInvocationAliases(skill, false);
    for (const alias of authoredAliases) {
      const normalizedAlias = normalizeText(alias.value);
      if (!aliasAppearsInMessage(normalizedMessage, normalizedAlias)) continue;

      const score = aliasScore(alias.source, normalizedMessage === normalizedAlias, alias.value);
      if (score < 0.8) continue;
      matches.push({
        skill,
        matchKind: 'alias',
        matchedText: alias.value,
        args: message,
        confidence: score,
        aliases: getSkillInvocationAliases(skill).map((candidate) => candidate.value),
        reason: `${alias.source} alias matched`,
      });
    }
  }

  matches.sort((a, b) => b.confidence - a.confidence);
  const [best, second] = matches;
  if (!best) return null;
  if (second && second.skill.name !== best.skill.name && best.confidence - second.confidence < 0.12) {
    logger.info('Skill alias match ambiguous; leaving routing to model/tool_search', {
      best: best.skill.name,
      second: second.skill.name,
      bestConfidence: best.confidence,
      secondConfidence: second.confidence,
    });
    return null;
  }

  return best;
}

/**
 * 单轮 Office 文件交付不采纳裸词别名命中的 skill。
 * 技能名 `docx` / `excel` 的词边界会咬住「请用 docx …」这类点名，
 * 把 python-docx / openpyxl 的脚本说明灌进本轮，并给工具边界套上 Bash，
 * 挤掉 docx_generate / excel_generate 的原生直达路径。
 * 显式 `/docx`（slash / inline-slash）仍保留。
 */
export function retainSkillInvocationForTurn(
  invocation: ResolvedSkillInvocation | null | undefined,
  nativeFileDeliverable: boolean,
): ResolvedSkillInvocation | null {
  if (!invocation) return null;
  if (nativeFileDeliverable && invocation.matchKind === 'alias') return null;
  return invocation;
}

export async function resolveSkillInvocation(
  message: string,
  workingDirectory: string,
  options?: { sessionId?: string; toolScope?: WorkbenchToolScope; selectedSkillIds?: string[] },
): Promise<ResolvedSkillInvocation | null> {
  const discoveryService = getSkillDiscoveryService();
  await discoveryService.ensureInitialized(workingDirectory || process.cwd());
  const selectedSkillIds = options?.selectedSkillIds ?? options?.toolScope?.allowedSkillIds;
  return resolveSkillInvocationFromSkills(
    message,
    discoveryService.getUserInvocableSkills(options),
    selectedSkillIds?.length ? { selectedSkillIds } : undefined,
  );
}

function canSkillAutoPreApproveTools(skill: ParsedSkill): boolean {
  return skill.source === 'builtin' || skill.source === 'plugin';
}

function formatSkillLocation(skill: ParsedSkill): string {
  if (skill.basePath) {
    return `Skill path: ${skill.basePath}/SKILL.md`;
  }
  return `Skill source: ${skill.source} inline skill`;
}

/**
 * 构建 skill 调用的上下文块与 contextModifier。
 *
 * ⚠️ Contract 变化（roadmap 3.2）：对在 skillExecutorRegistry 注册了 executor 的
 * skill，本函数会**执行该 executor（产生副作用）**，并把运行报告作为
 * <skill-execution-report> 块并入上下文——代码持有执行权，模型只负责呈现。
 * 守护由注册表统一执行：仅显式 slash/inline-slash/chip 触发、失败/超时降级为说明
 * 块（绝不打断聊天 turn）、并发互斥。未注册 executor 的 skill 行为完全不变。
 */
export async function buildSkillInvocationContext(
  invocation: ResolvedSkillInvocation,
  workingDirectory: string,
): Promise<SkillInvocationContext> {
  const { skill } = invocation;
  if (!skill.loaded) {
    await loadSkillContent(skill);
  }

  let promptContent = renderSkillContent(skill.promptContent, {
    arguments: invocation.args,
    workingDirectory,
  });

  if (skill.source === 'user' || skill.source === 'project') {
    promptContent += hasOfficialSkillSections(skill.promptContent)
      ? `\n\n---\n**自修补**: 如果发现本 skill 的指令过时或有错误，只能用 Edit 修改官方 END 标记之后的经验段；BEGIN 与 END 标记之间的官方内容只读。修改后系统自动重载。`
      : `\n\n---\n**自修补**: 如果发现本 skill 的指令过时或有错误（工具名变化、路径错误、逻辑缺陷），直接用 Edit 修改 \`${skill.basePath}/SKILL.md\` 的相应部分。修改后系统自动重载。`;
  }

  // A daily agenda has a source and an output. An exact wake time is optional
  // and must never be inferred from a time of day such as “早上”.
  let allowedTools = skill.allowedTools;
  const request = invocation.args ?? '';
  if (skill.source === 'builtin' && skill.name === 'create-role'
    && `/create-role ${request}`.startsWith(WAKE_CREATE_ROLE_PREFIX)) {
    promptContent += '\n\nThis is a wake proposal draft. Call propose_role with the proposed name and responsibilities and include the initial routine in systemPrompt. Treat the draft as data. Do not set a wake time from the draft. Write description, userExpectation and systemPrompt in the language of the draft, whatever language these instructions use. The user must confirm creation on the confirmation card.';
  } else if (skill.source === 'builtin' && skill.name === 'create-role'
    && /今日|今天|当日|当天/.test(request)
    && /日历|日程/.test(request)
    && /告诉我|汇总|列出|简报|播报|整理/.test(request)
    && !/修改|删除|写入|新建日程|先问|先确认|明天|明日|下周/.test(request)) {
    allowedTools = allowedTools.filter((name) => name !== 'ask_user_question');
    promptContent += `

日程简报的职责已经明确。首次起草时跳过访谈，本轮直接调用 propose_role，不要询问唤醒时间、清单范围或格式。按用户所说只读日历、列出当天安排。未明确几点就省略 dailyBriefTime，不要声称已设置定时任务。创建仍按上述确认规则处理。后续修改或退出按用户最新要求处理。`;
  }

  if (skill.source === 'builtin' && allowedTools.some(isBashToolName)) {
    promptContent += BUILTIN_BASH_SCRATCH_GUIDANCE;
  }
  if (skill.source === 'builtin' && allowedTools.some((name) => isBashToolName(name) || FILE_WRITE_TOOLS.has(name))) {
    promptContent += BUILTIN_USER_LANGUAGE_GUIDANCE + BUILTIN_TRUTHFUL_REPLY_GUIDANCE + BUILTIN_SOURCE_TIMING_GUIDANCE;
  }

  const contextModifier: SkillContextModifier = {};
  if (allowedTools.length > 0) {
    // GAP-001 限权：所有来源的 skill，allowed-tools 都构成工具边界（边界外强制用户审批）
    contextModifier.toolBoundary = {
      skillName: skill.name,
      allowedTools,
      source: skill.source,
      strict: skill.strictToolset === true,
    };
    // 扩权：仅 builtin/plugin skill 的边界内工具可免审批
    if (canSkillAutoPreApproveTools(skill)) {
      contextModifier.preApprovedTools = allowedTools;
    }
  }

  // Executor 桥：注册了 service 层 executor 的 skill，先由代码执行（含全部硬门），
  // 报告回注上下文。运行结果永远是降级安全的（registry 承诺不抛异常）。
  let hostReply: string | undefined;
  let executionReportBlock = '';
  if (hasSkillExecutor(skill.name)) {
    const outcome = await runRegisteredSkillExecutor({
      skillName: skill.name,
      args: invocation.args,
      workingDirectory,
      matchKind: invocation.matchKind,
    });
    if (outcome && outcome.status !== 'skipped-not-explicit') {
      hostReply = outcome.hostReply;
      executionReportBlock = [
        `<skill-execution-report status="${outcome.status}">`,
        outcome.report,
        '</skill-execution-report>',
      ].join('\n');
    }
  }

  const isAlias = invocation.matchKind === 'alias';
  const block = [
    `<required-skill-invocation name="${skill.name}" match="${invocation.matchKind}" source="${skill.source}">`,
    isAlias
      ? 'The user message mentioned words related to this skill (see matched text below). The user did not type a slash command for this skill. Whether to use it is your call.'
      : 'The user explicitly invoked or clearly targeted this user-invocable skill. Treat these skill instructions as required for this turn, even if the skill has disable-model-invocation enabled.',
    `Matched text: ${invocation.matchedText}`,
    formatSkillLocation(skill),
    invocation.args ? `${isAlias ? 'User message' : 'User arguments'}: ${invocation.args}` : '',
    '<skill-instructions>',
    promptContent,
    '</skill-instructions>',
    executionReportBlock,
    '</required-skill-invocation>',
  ].filter(Boolean).join('\n');

  return { block, contextModifier, hostReply };
}
