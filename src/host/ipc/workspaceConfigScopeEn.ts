// ============================================================================
// 设置 → Workspace 的「配置范围」摘要：英文界面下的文案（FB-1290）。
//
// 摘要在 workspaceConfigScope.ts 里用中文拼出来（大量模块级表格 + 运行时探测结果）。
// 这里在 IPC 出口做一次整体替换：界面语言是英文时，把摘要里每一条已知的中文句子
// 换成英文，路径、文件名等其它字符串原样不动。中文界面不经过这里，输出逐字不变。
//
// 新增或改动中文句子时必须在这里补英文，否则英文界面会原样露出中文——
// tests/unit/ipc/workspaceConfigScopeEn.test.ts 会逐条核对源码里的中文句子是否都有对应。
// ============================================================================

import { workspaceScopeLabels } from '../../shared/i18n/workspaceScopeLabels';

const EXACT: Record<string, string> = {
  // 写到哪一层的建议
  '称呼、习惯和记忆': 'Identity, memory and personal preferences',
  '你希望 Neo 怎么称呼你、记住哪些事，以及在各个项目里都要遵循的习惯。': 'How you like to be addressed, personal habits, private memory and defaults that apply across projects.',
  '存到「用户级」，不要放进团队共享的文件或模板。': 'Write to the User layer; keep it out of project templates and team repositories.',
  '项目说明和团队约定': 'Project profile, rules and team conventions',
  '项目要做什么、用哪些工具、怎样检查成果，以及团队如何协作。': 'Project facts, tech stack, test commands, path rules and collaboration constraints.',
  '存到「项目级」，共享前删掉自己的文件路径、账号和密钥。': 'Write to the Project layer; before committing, make sure it has no personal paths, accounts or tokens.',
  '团队共用的连接器模板': 'Shared MCP templates',
  '团队都需要的连接器名称、启动方式、通用设置和暂未启用的草稿。': 'MCP server names, commands, base arguments and disabled drafts the whole team needs.',
  '模板存到「项目级」，密钥、私人地址和端口留在「本机私有」或「用户级」。': 'Templates can go in the Project layer; keys, private endpoints and machine ports belong in Local/User.',
  '连接器的私人设置': 'MCP tokens, ports and private endpoints',
  '你的登录凭证、文件路径、这台电脑或内网的地址和端口。': 'Personal credentials, local paths, localhost, internal addresses and private service settings.',
  '存到「本机私有」，多个项目共用的存到「用户级」，都不要随文件夹发给别人。': 'Write to the Local override file or the User layer; keep it in gitignore.',
  '自动化规则': 'Hooks and automation commands',
  '自动检查文件、整理格式或在这台电脑上执行的其他操作。': 'Lint, typecheck, formatting, audit and local helper scripts.',
  '团队共用的规则存到「项目级」，自己的规则存到「用户级」，这台电脑的路径留在「本机私有」。': 'Team checks go in Project hooks; personal automation goes in User hooks; local paths go in Local.',
  '技能、助手和工作流模板': 'Skills, agents and workflow templates',
  '可以重复使用的技能、自定义助手和团队工作流程。': 'Reusable skills, agent definitions, team workflows and capability templates.',
  '共用模板存到「项目级」，自己的做法和账号留在「用户级」，这台电脑的路径留在「本机私有」。': 'Shared templates go in Project; private methods, accounts and local paths stay in User/Local.',
  '界面偏好和最近打开的文件夹': 'UI preferences and recent folders',
  '窗口设置、最近打开的工作文件夹、浏览器资料和应用保存的数据。': 'Window preferences, recent workspaces, browser profile, cache and the local database.',
  'Neo 会自动存到「运行态」，无需复制到项目文件夹。': 'Let Settings write these to Runtime; do not copy them into project configuration.',
  // 共享前的安全提示
  '这台电脑上的完整路径': 'Absolute local paths',
  '共享前改成从项目文件夹开始的路径，或把完整路径移到「本机私有」或「用户级」。': 'Before sharing, switch to relative paths or environment variables, or move it to the Local/User layer.',
  '可能含有密码或密钥': 'Possible secrets',
  '共享前删掉密码或密钥，只在「本机私有」保存。': 'Do not share the raw value; use an environment variable or secretRef, or keep it in private local configuration.',
  '仅这台电脑或内网可用的地址': 'localhost / internal endpoints',
  '共享模板中留空，实际地址填在「本机私有」。': 'Keep placeholders in shared templates; put the real address in the Local override.',
  '可能造成损失的操作': 'Risky shell patterns',
  '共享前限制操作范围或要求执行前确认，也可以只把规则留在「用户级」。': 'Before sharing, turn it into a restricted script or an explicitly confirmed action, or keep it in personal hooks only.',
  '自动化规则写在了 settings.json 里': 'Hooks are defined in settings.json',
  'Neo 不会从 settings.json 读取自动化规则，只会从 hooks/hooks.json 读取。': 'settings.json contains a hooks field, but hooks are read from hooks/hooks.json.',
  '请把自动化规则移到 .code-agent/hooks/hooks.json，其他设置留在 settings.json。': 'Move project hooks to .code-agent/hooks/hooks.json and keep only non-hook settings in settings.json.',
  'hooks.json 放错了位置': 'hooks.json is not in the expected location',
  '发现 .code-agent/hooks.json，项目的自动化规则应放在 .code-agent/hooks/hooks.json。': 'Found .code-agent/hooks.json; project hooks are expected at .code-agent/hooks/hooks.json.',
  '请把文件移到 .code-agent/hooks/hooks.json，否则这些规则不会生效。': 'Move the file to .code-agent/hooks/hooks.json so the team does not assume it is already in effect.',
  ...Object.fromEntries(Object.values(workspaceScopeLabels).map(({ zh, en }) => [zh, en])),
  // User 层
  '你希望 Neo 在所有项目里使用的称呼和沟通方式。': 'Persona, form of address, communication style and long-term preferences across projects.',
  '个人自动化规则': 'Global hooks',
  '你在所有工作文件夹中都会用到的自动操作。': 'Personal automation inherited by every workspace.',
  '个人连接器': 'User MCP',
  '你在各个项目中都能使用的连接器。': 'Personal MCP servers available across projects.',
  '你安装的技能': 'Personal skills',
  '只有你自己可以使用的技能。': 'Skills installed for the current user.',
  '个人助手': 'Personal agents',
  '你为自己创建的助手。': 'Custom agent definitions for the current user.',
  'Neo 记住的个人偏好、你做过的纠正和最近的对话记录。': 'User memory, profile, corrections and the recent conversation index.',
  // Project 层
  '这里的自动化规则不会生效，请移到 .code-agent/hooks/hooks.json。': 'Hooks defined here are not read; use .code-agent/hooks/hooks.json instead.',
  '项目目标、工具使用限制、检查方法和团队约定。': 'Project positioning, technical constraints, test commands and team conventions.',
  '项目自动化规则': 'Project hooks',
  '团队统一执行的格式检查、内容核对和审核操作。': 'Project-wide lint, typecheck, verification and audit actions.',
  '项目设置': 'Project settings',
  '团队共用的设置，自动化规则请另存到 hooks/hooks.json。': 'File-based project settings; hooks belong in hooks/hooks.json.',
  '项目连接器': 'Project MCP',
  '团队共用的连接器模板。': 'MCP server templates shared by the team.',
  '项目自带的技能': 'Project skills',
  '随项目文件夹一起共享的技能模板。': 'Skill templates that travel with the project.',
  '项目助手': 'Project agents',
  '随项目文件夹一起共享的自定义助手。': 'Custom agent definitions that travel with the project.',
  'Neo 在这个工作文件夹里要遵循的说明。': 'Workspace instruction file.',
  '这个工作文件夹里供 Claude 使用的说明，Neo 也能读取。': 'Claude-compatible instruction file.',
  // Local 层
  '仅供你在这个项目中使用的连接器密钥、端口和私人地址。': 'Tokens, ports and private endpoints for your own machine within this project.',
  'Neo 只能使用其中一部分 Claude 设置。': 'Claude-compatible local settings; Agent Neo only inherits part of them.',
  '仅用于兼容 Claude，其他本机设置请分开保存。': 'Kept for compatibility; not a general local layer',
  // Runtime 层
  '应用设置': 'App settings',
  '你在设置页面查看和修改的内容。': 'The main configuration file that Settings reads and writes.',
  '应用记录': 'App database',
  '这台电脑上保存的对话、消息、记忆和工具使用记录。': 'Local database of conversations, messages, memory and tool records.',
  '浏览器资料': 'Browser profile',
  '托管浏览器保存的登录信息、浏览记录和临时文件。': 'Sign-in state, cookies, history and cache of the managed browser.',
  '内置设置': 'Built-in defaults',
  '没有相应设置文件时，Neo 使用的默认指令、自动化规则和功能。': 'Default prompts, hook events and capability definitions used when no file applies.',
  // 四层的总说明
  '只对你自己生效，这台电脑上的所有项目都会用到，不会随项目发给别人。': 'Configuration and capabilities private to the current OS user, across projects.',
  '存在当前工作文件夹里，拿到这个文件夹的人都会用到；共享前先看下方检查结果。': 'Team configuration that follows the current workspace and can be committed after review.',
  '尚未选择工作文件夹': 'No workspace set',
  '只对你自己、只在这台电脑的这个项目里生效，不要发给别人。': 'Personal overrides and private endpoints for the current project; keep them in gitignore.',
  'Neo 在这台电脑上自动保存的设置和数据，不用手动修改。': 'Settings, the database, the browser profile and built-in fallbacks.',
};

const PATTERNS: Array<[RegExp, (match: RegExpExecArray) => string]> = [
  [/^(\d+) 项$/, (m) => (m[1] === '1' ? '1 item' : `${m[1]} items`)],
  [/^发现 (\d+) 处路径指向这台电脑上的文件或文件夹。$/, (m) => `Found ${m[1]} absolute local path reference(s).`],
  [/^发现 (\d+) 处内容可能含有密码或密钥。$/, (m) => `Found ${m[1]} possible credential(s) or sensitive field(s).`],
  [/^发现 (\d+) 处地址仅这台电脑或内网可用。$/, (m) => `Found ${m[1]} local or internal endpoint(s).`],
  [/^发现 (\d+) 处操作可能造成损失。$/, (m) => `Found ${m[1]} risky shell command pattern(s).`],
];

/** 单条字符串：已知中文句子换成英文，其余原样返回。 */
function translateConfigScopeText(text: string): string {
  const exact = EXACT[text];
  if (exact !== undefined) return exact;
  for (const [pattern, render] of PATTERNS) {
    const match = pattern.exec(text);
    if (match) return render(match);
  }
  return text;
}

/** 把整份摘要里的字符串逐个过一遍 translateConfigScopeText，结构不变。 */
export function toEnglishConfigScope<T>(value: T): T {
  if (typeof value === 'string') return translateConfigScopeText(value) as T;
  if (Array.isArray(value)) return (value as unknown[]).map((item) => toEnglishConfigScope(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, toEnglishConfigScope(item)]),
    ) as T;
  }
  return value;
}
