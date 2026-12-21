import { ROLE_PROACTIVITY, SWARM_GOAL } from '../../../shared/constants';

/** advance 多步推进时模型给出的 goal 提案（内部文档 §3.2） */
export interface AdvanceGoalProposal {
  goal: string;
  /** 可选的闸1 验证命令；缺省时把 goal 文本作为闸2 软评审条件 */
  verify?: string;
}

/** 从 advance 醒来产出解析 goal 提案。 有 <goal> 标记 → 返回提案（含可选 <verify>）；无 → 返回 null（按普通 advance 处理，不发起 goal run）。 */
export function parseAdvanceGoalProposal(finalOutput: string): AdvanceGoalProposal | null {
  const goalMatch = finalOutput.match(SWARM_GOAL.GOAL_TAG_PATTERN);
  const goal = goalMatch?.[1]?.trim();
  if (!goal) return null;
  const verifyMatch = finalOutput.match(SWARM_GOAL.VERIFY_TAG_PATTERN);
  const verify = verifyMatch?.[1]?.trim();
  return verify ? { goal, verify } : { goal };
}

// A wake can repeat diagnostic tags. None of their contents are task instructions.
const WAKE_METADATA = new RegExp([
  ROLE_PROACTIVITY.DECISION_TAG_PATTERN,
  ROLE_PROACTIVITY.RATIONALE_TAG_PATTERN,
  ROLE_PROACTIVITY.EVIDENCE_TAG_PATTERN,
  ROLE_PROACTIVITY.BASIS_TAG_PATTERN,
].map((pattern) => pattern.source).join('|'), 'gi');

const ADVANCE_SIGNAL_PATTERN = /(?:\bto-?dos?\b|\bnot yet (?:done|completed|finished)\b|待办|未完成|下一步(?:需要|要)|还没做|尚未|待处理|待推进|未验证|verify|test\s+-f)/i;
const VERIFY_COMMAND_PATTERN = /(?:^|[\s，。；;])((?:test\s+-f\s+(?:"[^"]+"|'[^']+'|[^\s，。；;]+))|(?:npx\s+vitest\s+run[^\n，。；;]*)|(?:npm\s+(?:run\s+)?test[^\n，。；;]*)|(?:pnpm\s+test[^\n，。；;]*)|(?:yarn\s+test[^\n，。；;]*))/im;

// Keep colons with their labels (TODO: send B) and periods inside filenames.
const CLAUSE_BOUNDARY = /(?<=[，,。；;！？!?、\n])|(?<=\.)(?=\s|$)/;
// A bare trailing zero may be an argument or a version. Only a TODO count means absence.
const ABSENCE_EN = /\b(?:no|none|zero|nothing|without|not any|(?:are|is|was|were|do|does|have|has)n['’]t)\b.*\b(?:to-?dos?|pending|verify|test\s+-f)\b|\b0\s+(?:open\s+|remaining\s+)?to-?dos?\b|\b(?:none|zero|nothing left|not required|not needed|to-?dos?\s*[:：]?\s*0)\s*[.,;!?]?\s*$/i;
// “没有未完成的待办” denies a task. “待办：还没有提交” denies completion.
const ABSENCE_ZH = /没有(?=.{0,16}(?:待办|待处理|待推进|未完成|未验证|尚未|需要(?:处理|跟进|推进)|to-?dos?|verify|test\s+-f))|并无|暂无|(?:无须|无需|不必|不存在)(?=.*(?:待办|待处理|未完成|处理|推进|跟进|验证|to-?dos?|verify|test\s+-f))|不再需要|写不出|无(?:任何|遗留|剩余|待|未|尚|\s*to-?dos?)|(?:待办|to-?dos?|待处理事项)\s*[:：]?\s*(?:无|零|0|没有了?(?=\s*(?:[。！？，；]|$)))/i;
// Match a status predicated of the task, not a status buried in its instructions.
// In “TODO: verify the upload is completed” the predicate belongs to the upload.
const TASK_STATUS_EN = /\bto-?dos?\b(?:\s+(?:list|items?))?\s*[:：-]?\s*(?:(?:is|are|was|were|has|have|been|all|now|already|currently|fully|successfully|marked|as)\s+)*(?:empty|done|completed|resolved|finished|closed|cleared)\b/i;
const COMPLETED_TASKS_EN = /\b(?:done|completed|resolved|finished|closed|cleared)\s+(?:all\s+)?(?:the\s+)?to-?dos?\b/i;
const EMPTY_LIST_ZH = /(?:待办|to-?dos?)(?:列表|清单|事项)?\s*[:：]?\s*(?:目前|当前|现在|已经|已)?(?:为|是)?空(?:的|白)?(?=[\s。！？；，、]|$)/i;
const COMPLETION_ZH = /(?:完成了|做完了?|已处理)(?!的)|清[零空]了|(?:已|均|都|全部|全都)(?:于\S{1,12}?)?(?:经|被|全部|均|都|处理|办理|验证)*(?:做完|完成|完毕|结束|解决|清[零空]|关闭|办结|处理完|通过)(?!的)/;

// A separated status annotates the task. An unmarked condition such as
// “verify the upload is completed” remains part of the instruction.
const TRAILING_STATUS = /(?:[（(【[—–]|\s-)\s*(?:task\s+)?(?:已?(?:完成|解决|办结|处理完毕)|done|completed|resolved|finished|closed|cleared)\s*[）)】\]]?\s*[。；，、！？.,;!?]?\s*$/i;

// Action cues for short labels and instructions containing negative conditions.
const IMPERATIVE_HEAD = /^(?:(?:please\s+)?(?:notify|tell|inform|send|submit|verify|check|confirm|ensure|validate|report|sync|reply|upload|email)\b|请?(?:通知|告知|告诉|发(?!票|布|货|言|起|送任务)|做完(?=[^了的\s。！？；，、])|提交|确认|检查|验证|汇报|同步|回复|上传|核对|确保))/i;
const NAMED_STATUS_EN = /\b(?:is|are|was|were|has been|have been)\s+(?:(?:already|now|fully|successfully)\s+)*(?:done|completed|resolved|finished|closed|cleared)\b/i;

const TASK_LABEL = /(?:待办|\bto[ -]?dos?|\bnext(?: step)?)\s*[:：]\s*|下一步(?:需要|要)\s*[:：]?\s*/i;

function startsInstruction(body: string): boolean {
  return IMPERATIVE_HEAD.test(body);
}

// A finite completion predicate closes its subject by default, even when
// the subject begins with an action word. Only a nested proposition (what
// to check, communicate, or wait for) leaves the outer action open.
function isEmbeddedStatus(subject: string): boolean {
  if (/\b(?:when|once|if|after|until|whether)\b|是否|等到|之后/i.test(subject)) return true;
  // "that" can point to the subject itself. Require a communication
  // action before treating the following proposition as message content.
  if (/^(?:please\s+)?(?:email|send|report|reply|message|write)\b.*\b(?:that|confirming|stating|explaining|saying|reporting)\s+\S/i.test(subject)) return true;
  if (/(?:[这该]一?项(?:任务|工作)?|这个任务)$/.test(subject)) return false;
  return /^(?:please\s+)?(?:verify|ensure|validate|check|confirm|notify|tell|inform)\s+(?!of\b)\S/i.test(subject)
    || /^请?(?:通知|告知|告诉|检查|验证|确认|核对|确保).+/.test(subject);
}

// "Next" alone also introduces ordinary prose. Require an action for these labels.
function hasAdvanceSignal(text: string): boolean {
  return ADVANCE_SIGNAL_PATTERN.test(text) || text.split(/\b(?:to do|next(?: step)?)\s*[:：]\s*/i)
    .slice(1).some(startsInstruction);
}

function describesCompletion(clause: string, label: RegExpExecArray | null, body: string): boolean {
  if (label) {
    const task = clause.slice(label.index);
    const englishStatus = NAMED_STATUS_EN.exec(body);
    const predicate = englishStatus ?? COMPLETION_ZH.exec(body);
    if (predicate) {
      const subject = body.slice(0, predicate.index).trim();
      if (isEmbeddedStatus(subject)) return false;
      const rest = body.slice(predicate.index + predicate[0].length);
      if (englishStatus || (!subject && !startsInstruction(body)) || /^了?\s*[。；，、！？.,;!?]?\s*$/.test(rest)) return true;
    }
    // Keep checks of an empty list or of completed TODOs as instructions.
    return !startsInstruction(body) && (TASK_STATUS_EN.exec(task)?.index === 0 || EMPTY_LIST_ZH.exec(task)?.index === 0);
  }
  if (/^(?:verify\b|ensure\b|核对|检查|验证|确认|确保)/i.test(clause.trim())) return false;
  if (TASK_STATUS_EN.test(clause) || EMPTY_LIST_ZH.test(clause)) return true;
  return COMPLETED_TASKS_EN.test(clause) || COMPLETION_ZH.test(clause);
}

const UNFINISHED = /没(?:有)?(?:做完|完成|处理完|解决|办结|清[零空])|(?:\bnot|n['’]t) (?:yet )?(?:done|completed|resolved|finished|closed|cleared)\b|未完成|还没做|尚未|未验证/i;

// A report can describe someone else's backlog and explicitly say the role has no action.
// Explicit assignment denials are local to a clause. Only a reply-wide
// disclaimer can discount other descriptive mentions in that same reply.
// A negated predicate may deny the assignment ("not assigned to me") or
// the classification itself ("not a TODO"). Keep it local to its clause.
const NOT_ASSIGNED = /(?:并非|不是|未曾?|没有)被?(?:指派|分配|留|交)给我|(?:\bnot|\bnever|n['’]t) assigned to me\b/i;
const NOT_A_TASK = /(?:并?不是|并非|不算|不属于|不构成)\s*(?:一[项个条]|任何)?(?:我的|需要我处理的|遗留的?)?\s*(?:待办|to-?dos?)|(?:\bnot|n['’]t)\s+(?:(?:a|an|my|remaining|open|pending|actual|real)\s+)*to-?dos?\b/i;
const CONDITIONAL_OFFER = /我可以.*(?:先问你|先征得|等你确认)|\bI can\b.*\b(?:with your approval|if you agree)\b/i;
const USER_CONFIRMATION = /(?:需要|建议由|还得)你(?:确认|核实|决定)/;
const SELF_ASSIGNED = /我(?:自己|这边)?(?:还|仍)?(?:有|负责|需要|要|得|的)|由我(?:来|负责)|\b(?:my to-?dos?|I (?:have|need to|must))\b/i;
// Inability to act on behalf of others is explicit even when the work
// itself is domain-specific and has no generic "complete" or "verify" verb.
const CANNOT_ACT_FOR_OTHERS = /我(?:这边|在本地)?(?:既|也)?(?:没法|无法|不能)(?:替|代替|代为|代表)/;
const NO_ROLE_ACTION = /(?:不是我(?:在本地)?能|我(?:这边|在本地)?(?:既|也)?(?:没法|无法|不能)|没有(?:一项是)?我能|没有可(?:以|自动|执行|验证)|无可执行|不做推进|不适合我).{0,24}(?:推进|本地|完成|验证|修复|动作|做完|改文件|汇报)|\b(?:nothing (?:for me|I can)|no (?:local )?action (?:for me|I can))\b/i;
const BACKLOG_REFERENCE = /(?:这些|上述|那些|这几条|[一二三四五六七八九十两\d]+[条个项][\u4e00-\u9fff]{0,10})待办|(?:列|写|记|挂)(?:着|有|了|出)待办|(?:有|着|在|属|仍|是|为)未完成|未完成的?(?:事?项|待办|依赖)|待办(?:都|全部|分别)|\b(?:those|these|their) to-?dos?\b/i;
const DIRECT_STEP = /\bto-?dos?\s*[:：]|(?:待办|未完成)\s*[:：]|下一步(?:需要|要)|还没做|尚未|未验证|test\s+-f/i;

function openWakeText(source: string, isReply = false): string {
  const noRoleAction = isReply && (NO_ROLE_ACTION.test(source) || CANNOT_ACT_FOR_OTHERS.test(source));
  return source
    // A linked artifact can itself live in a directory named TODO.
    .replace(/\]\([^)\n]+\)/g, ']')
    // A trailing annotation may close a whole list. A new task label starts
    // its own scope even when separated from the previous one by a comma.
    .split(/(?<=[。；;！？!?\n])|(?<=\.)(?=\s|$)|(?<=[，,、])(?=\s*(?:待办|to-?do)\s*[:：])/i)
    .flatMap((task) => {
      const clauses = task.split(CLAUSE_BOUNDARY);
      // An annotation closes a list, but cannot close an earlier clause
      // that independently says work is unfinished.
      if (TRAILING_STATUS.test(task) && !clauses.slice(0, -1).some((part) => UNFINISHED.test(part))) return ['\n'];
      const needsUser = isReply && USER_CONFIRMATION.test(task);
      return clauses.map((clause) => {
        if (TRAILING_STATUS.test(clause)) return '\n';
        // Negation within a requested check describes its condition.
        const label = TASK_LABEL.exec(clause);
        const body = label ? clause.slice(label.index + label[0].length) : clause.trim();
        if (!(label && startsInstruction(body)) && (ABSENCE_EN.test(clause) || ABSENCE_ZH.test(clause))) return '\n';
        const deferred = isReply && CONDITIONAL_OFFER.test(clause);
        // With an explicit reply-wide inability to act, a generic backlog
        // noun is descriptive. Direct steps and self-assignments still win.
        const reported = (noRoleAction && /待办|未完成|待处理|待推进|\bto-?dos?\b/i.test(clause))
          || ((needsUser || deferred) && BACKLOG_REFERENCE.test(clause));
        if (!DIRECT_STEP.test(clause) && (NOT_ASSIGNED.test(clause) || NOT_A_TASK.test(clause) || (reported && !SELF_ASSIGNED.test(clause)))) return '\n';
        if (UNFINISHED.test(clause)) return clause;
        return describesCompletion(clause, label, body) ? '\n' : clause;
      });
    })
    .join('');
}

function cleanInferredText(text: string): string {
  return text
    .replace(/^\s*-\s*\d{4}-\d{2}-\d{2}\s*\|[^|\n]*\|\s*/, '')
    .replace(/^[\s\-*[\]\d.)]+/, '')
    .replace(/^下一步(?:需要|要)[:：]?\s*/, '')
    .replace(/^目标是[:：]?\s*/, '')
    .replace(/[。；;，,]+$/g, '')
    .trim();
}

function inferVerifyCommand(text: string): string | undefined {
  const command = text.match(VERIFY_COMMAND_PATTERN)?.[1]?.trim();
  // The expected outcome after a test command is prose, not a CLI argument.
  return command ? cleanInferredText(command.replace(/\s+(?:全部|均|都)通过\s*$/, '')) : undefined;
}

function inferGoalText(text: string, verify?: string): string {
  const explicitGoal = text.match(/(?:目标是|下一步(?:需要|要))[:：]?\s*([^\n。]+)/)?.[1];
  if (explicitGoal) return cleanInferredText(explicitGoal);

  // Filtered clauses leave line breaks. Keep the rest of an open instruction
  // together so every step and list element reaches the goal's review criteria.
  for (const line of text.split('\n')) {
    if (line.includes(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX)) continue;
    const clauses = line.split(CLAUSE_BOUNDARY);
    const start = clauses.findIndex(hasAdvanceSignal);
    if (start >= 0) return cleanInferredText(clauses.slice(start).join('')).slice(0, 160);
  }

  const changedFile = text.match(/(?:创建|生成|写入|修改)\s+([A-Za-z0-9_.-]+\.(?:md|txt|json|tsx?|jsx?|html|css|xlsx?|pptx?))/)?.[1];
  if (changedFile && verify) return `完成 ${changedFile} 并通过 ${verify} 验证`;
  if (verify) return `完成履历中的未完成待办，并通过 ${verify} 验证`;
  return '推进履历中的未完成待办';
}

/** 模型偶尔会把明确的可验证下一步误标为 report。这里只在产出/角色资产里出现 强推进信号时做确定性兜底，避免把普通巡检简报伪装成 advance。 */
export function inferAdvanceGoalProposalFromWake(finalOutput: string, contextBlock?: string | null): AdvanceGoalProposal | null {
  const explicitProposal = parseAdvanceGoalProposal(finalOutput);
  if (explicitProposal) return explicitProposal;
  const reply = finalOutput.replace(WAKE_METADATA, '\n');
  const source = [openWakeText(reply, true), openWakeText(contextBlock ?? '')].join('\n');
  if (!hasAdvanceSignal(source)) return null;
  const verify = inferVerifyCommand(source);
  const goal = inferGoalText(source, verify);
  return verify ? { goal, verify } : { goal };
}
