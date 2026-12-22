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
  '称呼、习惯和记忆': 'Names, habits and memory',
  '你希望 Neo 怎么称呼你、记住哪些事，以及在各个项目里都要遵循的习惯。': 'How Neo should address you, what to remember and which habits to follow across projects.',
  '存到「用户级」，不要放进团队共享的文件或模板。': 'Save these under User. Leave them out of shared files and templates.',
  '项目说明和团队约定': 'Project instructions and team agreements',
  '项目要做什么、用哪些工具、怎样检查成果，以及团队如何协作。': 'Project goals, tools, ways to check the work and how the team works together.',
  '存到「项目级」，共享前删掉自己的文件路径、账号和密钥。': 'Save these under Project. Remove personal file paths, accounts and keys before sharing.',
  '团队共用的连接器模板': 'Shared connector templates',
  '团队都需要的连接器名称、启动方式、通用设置和暂未启用的草稿。': 'Connector names, startup instructions, common settings and drafts the team has yet to enable.',
  '模板存到「项目级」，密钥、私人地址和端口留在「本机私有」或「用户级」。': 'Save templates under Project. Keep keys, private addresses and ports under Local or User.',
  '连接器的私人设置': 'Private connector settings',
  '你的登录凭证、文件路径、这台电脑或内网的地址和端口。': 'Your sign-in details, file paths, and addresses and ports on this computer or your private network.',
  '存到「本机私有」，多个项目共用的存到「用户级」，都不要随文件夹发给别人。': 'Use Local for this project or User for several projects. Keep these details out of shared folders.',
  '自动化规则': 'Automation rules',
  '自动检查文件、整理格式或在这台电脑上执行的其他操作。': 'Automatic file checks, formatting and other actions on this computer.',
  '团队共用的规则存到「项目级」，自己的规则存到「用户级」，这台电脑的路径留在「本机私有」。': 'Use Project for team rules, User for your own rules and Local for paths on this computer.',
  '技能、助手和工作流模板': 'Skills, assistants and workflow templates',
  '可以重复使用的技能、自定义助手和团队工作流程。': 'Reusable skills, custom assistants and team workflows.',
  '共用模板存到「项目级」，自己的做法和账号留在「用户级」，这台电脑的路径留在「本机私有」。': 'Use Project for shared templates, User for personal methods and accounts, and Local for paths on this computer.',
  '界面偏好和最近打开的文件夹': 'Display preferences and recent folders',
  '窗口设置、最近打开的工作文件夹、浏览器资料和应用保存的数据。': 'Window settings, recent working folders, browser profiles and saved app data.',
  'Neo 会自动存到「运行态」，无需复制到项目文件夹。': 'Neo saves these under Runtime automatically. No need to copy them into the project folder.',
  // 共享前的安全提示
  '这台电脑上的完整路径': 'Full paths on this computer',
  '共享前改成从项目文件夹开始的路径，或把完整路径移到「本机私有」或「用户级」。': 'Use paths starting from the project folder, or move full paths to Local or User before sharing.',
  '可能含有密码或密钥': 'Possible passwords or keys',
  '共享前删掉密码或密钥，只在「本机私有」保存。': 'Remove passwords and keys before sharing. Save them only under Local.',
  '仅这台电脑或内网可用的地址': 'Addresses that work only on this computer or a private network',
  '共享模板中留空，实际地址填在「本机私有」。': 'Leave the address blank in shared templates and enter it under Local.',
  '可能造成损失的操作': 'Actions that could cause damage',
  '共享前限制操作范围或要求执行前确认，也可以只把规则留在「用户级」。': 'Limit what these actions can do, ask for confirmation before they run or keep the rules under User.',
  '自动化规则写在了 settings.json 里': 'Automation rules in the settings file',
  'Neo 不会从 settings.json 读取自动化规则，只会从 hooks/hooks.json 读取。': 'Neo reads automation rules from a separate file.',
  '请把自动化规则移到 .code-agent/hooks/hooks.json，其他设置留在 settings.json。': 'Move the rules to the project automation folder and leave other settings in place.',
  'hooks.json 放错了位置': 'Misplaced automation file',
  '发现 .code-agent/hooks.json，项目的自动化规则应放在 .code-agent/hooks/hooks.json。': 'The automation file is in the project settings folder instead of its automation subfolder.',
  '请把文件移到 .code-agent/hooks/hooks.json，否则这些规则不会生效。': 'Move the file to the automation subfolder so the rules can take effect.',
  ...Object.fromEntries(Object.values(workspaceScopeLabels).map(({ zh, en }) => [zh, en])),
  // User 层
  '你希望 Neo 在所有项目里使用的称呼和沟通方式。': 'Persona, form of address, communication style and long-term preferences across projects.',
  '个人自动化规则': 'Personal automation rules',
  '你在所有工作文件夹中都会用到的自动操作。': 'Personal automation inherited by every workspace.',
  '个人连接器': 'Personal connectors',
  '你在各个项目中都能使用的连接器。': 'Connectors you can use across projects.',
  '你安装的技能': 'Personal skills',
  '只有你自己可以使用的技能。': 'Skills installed for the current user.',
  '个人助手': 'Personal agents',
  '你为自己创建的助手。': 'Custom agent definitions for the current user.',
  'Neo 记住的个人偏好、你做过的纠正和最近的对话记录。': 'User memory, profile, corrections and the recent conversation index.',
  // Project 层
  '这里的自动化规则不会生效，请移到 .code-agent/hooks/hooks.json。': 'Move these rules to the project automation folder for them to take effect.',
  '项目目标、工具使用限制、检查方法和团队约定。': 'Project positioning, technical constraints, test commands and team conventions.',
  '项目自动化规则': 'Project automation rules',
  '团队统一执行的格式检查、内容核对和审核操作。': 'Formatting checks, content checks and reviews for the whole team.',
  '项目设置': 'Project settings',
  '团队共用的设置，自动化规则请另存到 hooks/hooks.json。': 'Shared team settings. Save automation rules separately.',
  '项目连接器': 'Project connectors',
  '团队共用的连接器模板。': 'Connector templates shared by the team.',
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
  '没有相应设置文件时，Neo 使用的默认指令、自动化规则和功能。': 'Default instructions, automation rules and features Neo uses when no settings file applies.',
  // 四层的总说明
  '只对你自己生效，这台电脑上的所有项目都会用到，不会随项目发给别人。': 'Configuration and capabilities private to the current OS user, across projects.',
  '存在当前工作文件夹里，拿到这个文件夹的人都会用到；共享前先看下方检查结果。': 'Team configuration that follows the current workspace and can be committed after review.',
  '尚未选择工作文件夹': 'No workspace set',
  '只对你自己、只在这台电脑的这个项目里生效，不要发给别人。': 'These settings apply only to this project on this computer. Keep them private.',
  'Neo 在这台电脑上自动保存的设置和数据，不用手动修改。': 'Settings, the database, the browser profile and built-in fallbacks.',
};

const PATTERNS: Array<[RegExp, (match: RegExpExecArray) => string]> = [
  [/^(\d+) 项$/, (m) => (m[1] === '1' ? '1 item' : `${m[1]} items`)],
  [/^发现 (\d+) 处路径指向这台电脑上的文件或文件夹。$/, (m) => `Found ${m[1]} full path(s) on this computer.`],
  [/^发现 (\d+) 处内容可能含有密码或密钥。$/, (m) => `Found ${m[1]} possible credential(s) or sensitive field(s).`],
  [/^发现 (\d+) 处地址仅这台电脑或内网可用。$/, (m) => `Found ${m[1]} address(es) on this computer or a private network.`],
  [/^发现 (\d+) 处操作可能造成损失。$/, (m) => `Found ${m[1]} potentially damaging action(s).`],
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
