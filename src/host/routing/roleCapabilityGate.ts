// ============================================================================
// Role Capability Gate — Desktop / Computer-Use Pre-Check
// ----------------------------------------------------------------------------
// Prevents desktop/GUI computer-operation tasks from being auto-routed or
// delegated via spawn_agent to restricted roles (such as content-only roles
// like 青禾) whose tool allowlist lacks computer_use / CUA tools.
// ============================================================================

const DESKTOP_OPERATION_TOOL_NAMES = new Set([
  'computer_use',
  'computer',
  'computeruse',
  'cua',
  'desktop_use',
  'gui_use',
  'gui_agent',
]);

// Negation and topic-discussion prefixes so negative instructions ("不要操作其他窗口",
// "do not use computer_use") and meta-topics ("写一篇关于如何用电脑操作的文章")
// are not mistaken for an imperative request to operate the desktop.
const ZH_NEGATION =
  /(?:不要|不需要?|没必要|用不着|(?<![特分])别|不用|无需|不必|禁止|切勿|勿|不可|不得|不)\s*(?:直接\s*)?/.source;
const EN_NEGATION =
  /\b(?:\w+n['’]t|cannot|can\s+not|do\s+not|never|not|without|no|avoid|skip)\s+(?:need\s+to\s+)?(?:(?:ever|directly)\s+)?/.source;
const ZH_TOPIC_PREFIX =
  /(?:如何|怎么|怎样|关于|介绍|讲解|科普|教程|分享|聊聊|讨论)\s*/.source;
const EN_TOPIC_PREFIX =
  /\b(?:how\s+to|about|guide\s+to|article\s+(?:on|about)|explain(?:ing)?)\s+/.source;

const DESKTOP_APP_NAMES =
  /(?:TextEdit|文本编辑|备忘录|Apple\s*Notes|Pages|Keynote|Numbers|Finder|访达|Notepad|Word|WPS|WeChat|微信|飞书桌面端|钉钉|Safari|Chrome|Firefox)/.source;

const EXPLICIT_DESKTOP_ZH = [
  /(?:使用|用|通过|借助|靠|走|采用|启用|开启|进行|执行)?\s*(?:后台|前台)电脑操作/.source,
  /(?:请|直接|使用|用|通过|借助|靠|走|进行|执行)\s*(?:直接\s*)?(?:使用|用|通过)?\s*(?:电脑操作|桌面操作|桌面控制|桌面自动化|键鼠操作|鼠标键盘操作|GUI\s*操作|界面操作)/.source,
  /(?:使用|用|通过|借助|调用|运行)\s*[「“`"']?(?:computer[\s_-]?use|computer\s*工具|cua)[」”`"']?/.source,
  /(?:直接|模拟)\s*(?:操作|操控|控制)\s*(?:电脑|桌面|屏幕|鼠标|键盘|GUI|图形界面)/.source,
  /直接(?:操作|操控|控制)[\u4e00-\u9fffA-Za-z0-9\s]{0,12}(?:窗口|界面|应用|软件|客户端)/.source,
  `(?:在|到|向|往)\\s*(?:${DESKTOP_APP_NAMES}|已(?:经)?打开的[^\\n，,。；;]{0,16}(?:窗口|应用|软件|文稿|文档|编辑器))\\s*(?:文稿|文档|窗口|应用|界面|里|中|内|上){0,3}\\s*(?:直接|逐段|逐行|逐字|模拟)?\\s*(?:输入|键入|打字|点击|粘贴|选中|编辑|操作|滚动|拖拽)`,
].join('|');

const EXPLICIT_DESKTOP_EN = [
  /\b(?:use|using|via|with|call|invoke|run)\s+(?:the\s+)?(?:background\s+|foreground\s+)?[`"']?(?:computer[\s_-]?use|computer\s+(?:tool|operation|control|automation)|cua|desktop[\s_-]?(?:use|control|operation|automation)|gui[\s_-]?(?:use|agent|control|operation|automation))[`"']?\b/.source,
  /\b(?:background|foreground)\s+computer\s+(?:operation|control|use|automation)\b/.source,
  /\b(?:desktop|gui)\s+(?:automation|control|operation|manipulation)\b/.source,
  /\b(?:directly\s+)?(?:operate|control|drive|interact\s+with)\s+(?:the\s+)?(?:desktop|gui|screen|mouse|keyboard|window|application|app|textedit)\b/.source,
  /\b(?:type|enter|paste|click|select|scroll|drag|input)\s+(?:(?:the\s+)?(?:text|paragraphs?|content|draft)\s+)?(?:directly\s+)?(?:in(?:to)?|on)\s+(?:the\s+)?(?:(?:already\s+)?open(?:ed)?\s+)?(?:TextEdit|Notes|Pages|Keynote|Notepad|Word|WPS|window|app|application|editor|GUI)\b/.source,
  /\bcomputer_use\b(?!\s+(?:tool\s+)?(?:tests?|specs?|docs?|documentation|schema|source|code|implementation|handler|module))/.source,
].join('|');

const DESKTOP_OPERATION_RE = new RegExp(
  `(?<blocked>${ZH_NEGATION}|${EN_NEGATION}|${ZH_TOPIC_PREFIX}|${EN_TOPIC_PREFIX})?(?<cue>${EXPLICIT_DESKTOP_ZH}|${EXPLICIT_DESKTOP_EN})`,
  'giu',
);

const FORBIDS_FILE_TOOLS_RE = new RegExp(
  [
    /(?:不要|不用|勿用|别用|禁止(?:使用)?|不得(?:使用)?|不可(?:使用)?|不能(?:使用)?|避免(?:使用)?|不借助|不通过)[^\n。；;]{0,24}(?:文件读写|读写文件|文件工具|文件操作|直接写文件|修改本地文件)/.source,
    /\b(?:do\s+not|don['’]t|never|avoid|without|no)\s+(?:use|using|touch|touching|edit|editing|modify|modifying)\s+(?:any\s+)?(?:(?:terminal|shell|scripts?)\s*(?:,|or|and)\s*)*(?:file\s+(?:read\s*[/&]\s*write|read|write|i\/o|tools?|operations?)|local\s+files?|read\s*[/&]\s*write\s+tools?)\b/.source,
  ].join('|'),
  'iu',
);

const FORBIDS_SHELL_TOOLS_RE = new RegExp(
  [
    /(?:不要|不用|勿用|别用|禁止(?:使用)?|不得(?:使用)?|不可(?:使用)?|不能(?:使用)?|避免(?:使用)?|不借助|不通过)[^\n。；;]{0,24}(?:终端|命令行|脚本|shell|bash)/.source,
    /\b(?:do\s+not|don['’]t|never|avoid|without|no)\s+(?:use|using|run|running)\s+(?:any\s+)?(?:terminal|shell|bash|command[\s-]?line|scripts?)\b/.source,
  ].join('|'),
  'iu',
);

const OPEN_DESKTOP_APP_TARGET_RE = new RegExp(
  [
    `(?:${DESKTOP_APP_NAMES}|桌面应用|当前窗口|活动窗口)\\s*(?:里|中|内|上)?(?:已经?|正)?打开的`,
    /(?:已经?|正)打开的[^\n，,。；;]{0,16}(?:窗口|应用|软件|文稿|文档|编辑器|TextEdit|文本编辑|备忘录)/.source,
    /\b(?:already\s+)?open(?:ed)?\s+(?:in\s+)?(?:TextEdit|Notes|Pages|Keynote|Notepad|Word|WPS|window|app|application|editor|document\s+in\s+(?:TextEdit|Notes|Pages|Notepad|Word|WPS))\b/.source,
  ].join('|'),
  'iu',
);

export interface TaskCapabilityRequirement {
  requiresDesktopOperation: boolean;
  forbidsFileTools: boolean;
  forbidsShellTools: boolean;
  targetsOpenDesktopApp: boolean;
  reasons: string[];
}

export interface RoleCapabilityCheckInput {
  task: string;
  role?: string;
  roleName?: string;
  tools: readonly string[] | undefined;
  /**
   * Auto-routing configs treat omitted/empty `tools` as unrestricted (all tools).
   * Subagent spawn passes an explicit allowlist, where empty means zero tools.
   */
  allowUnrestrictedWhenEmpty?: boolean;
}

export type RoleCapabilityCheckResult =
  | { compatible: true; requirement: TaskCapabilityRequirement }
  | {
      compatible: false;
      missingCapability: 'desktop_computer_use';
      reason: string;
      error: string;
      requirement: TaskCapabilityRequirement;
    };

export function hasDesktopOperationTool(tools: readonly string[]): boolean {
  return tools.some((tool) => DESKTOP_OPERATION_TOOL_NAMES.has(tool.trim().toLowerCase()));
}

export function analyzeTaskCapabilityRequirement(task: string): TaskCapabilityRequirement {
  if (typeof task !== 'string' || !task.trim()) {
    return {
      requiresDesktopOperation: false,
      forbidsFileTools: false,
      forbidsShellTools: false,
      targetsOpenDesktopApp: false,
      reasons: [],
    };
  }

  let hasExplicitDesktopCue = false;
  for (const match of task.matchAll(DESKTOP_OPERATION_RE)) {
    if (!match.groups?.blocked && match.groups?.cue) {
      hasExplicitDesktopCue = true;
      break;
    }
  }

  const forbidsFileTools = FORBIDS_FILE_TOOLS_RE.test(task);
  const forbidsShellTools = FORBIDS_SHELL_TOOLS_RE.test(task);
  const targetsOpenDesktopApp = OPEN_DESKTOP_APP_TARGET_RE.test(task);

  const reasons: string[] = [];
  if (hasExplicitDesktopCue) reasons.push('explicit_desktop_operation');
  if (targetsOpenDesktopApp && forbidsFileTools) reasons.push('open_desktop_app_without_file_tools');
  if (forbidsFileTools) reasons.push('forbids_file_tools');
  if (forbidsShellTools) reasons.push('forbids_shell_tools');

  return {
    requiresDesktopOperation: hasExplicitDesktopCue || (targetsOpenDesktopApp && forbidsFileTools),
    forbidsFileTools,
    forbidsShellTools,
    targetsOpenDesktopApp,
    reasons,
  };
}

export function checkRoleCapabilityForTask(
  input: RoleCapabilityCheckInput,
): RoleCapabilityCheckResult {
  const requirement = analyzeTaskCapabilityRequirement(input.task);
  if (!requirement.requiresDesktopOperation) {
    return { compatible: true, requirement };
  }

  const tools = input.tools;
  if (input.allowUnrestrictedWhenEmpty && (!tools || tools.length === 0)) {
    return { compatible: true, requirement };
  }
  if (tools && hasDesktopOperationTool(tools)) {
    return { compatible: true, requirement };
  }

  const label = input.roleName || input.role || 'dynamic';
  const toolSummary = tools && tools.length > 0 ? tools.join(', ') : 'none';
  const constraintNote = requirement.forbidsFileTools || requirement.forbidsShellTools
    ? ' and the task explicitly forbids file/shell tools'
    : '';
  const reason = `Role "${label}" lacks desktop/computer-use tools (${requirement.reasons.join(', ')})`;
  const error = `ROLE_CAPABILITY_MISMATCH: Role "${label}" does not have desktop/computer-use tools (available tools: ${toolSummary})${constraintNote}, so it cannot perform the direct desktop/GUI operation requested by this task. Execute this task directly in the main agent using computer_use / desktop tools instead of delegating to "${label}".`;

  return {
    compatible: false,
    missingCapability: 'desktop_computer_use',
    reason,
    error,
    requirement,
  };
}
