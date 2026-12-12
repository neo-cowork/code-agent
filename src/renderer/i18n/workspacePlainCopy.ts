import type {
  ConfigSafetyScanFinding,
  ConfigScopeItem,
  ConfigScopeLayerId,
  ConfigScopeSummary,
  ConfigWriteRecommendation,
} from '@shared/contract/configScope';
import type { BrowserWorkbenchStatusRow } from '../utils/workbenchPresentation';
import type { Language } from './index';

export const WORKSPACE_INSPECTOR_LABELS = {
  zh: {
    title: '运行状态详情',
    blocked: '受阻',
    ready: '就绪',
  },
  en: {
    title: 'Session Inspector',
    blocked: 'Blocked',
    ready: 'Ready',
  },
} as const;

export const WORKSPACE_LEGACY_SEARCH_TERMS = {
  currentWorkingDirectory: ['当前工作目录'],
  configScope: ['用户级', '项目级', '本机私有', '运行态'],
  localBridge: ['本地桥'],
} as const;

const ZH_SCOPE_LAYER_DESCRIPTIONS: Record<ConfigScopeLayerId, string> = {
  user: '跨项目、仅当前系统用户可见的个人配置与能力。',
  project: '跟随当前工作文件夹，可检查后与团队共享的项目配置。',
  local: '当前工作文件夹里仅保存在本机的覆盖项和私有地址，不参与团队共享。',
  runtime: '设置界面配置、本地数据库、托管浏览器独立环境和内置默认项。',
};

const ZH_SCOPE_ITEM_COPY: Record<string, { label?: string; description?: string; detail?: string; warning?: string }> = {
  'user-soul': {
    label: 'SOUL.md',
    description: '跨项目人格、称呼、沟通方式和长期偏好。',
  },
  'user-hooks': {
    label: '全局自动化钩子',
    description: '所有工作文件夹都会继承的个人自动化规则。',
  },
  'user-mcp': {
    label: '个人 MCP 配置',
    description: '跨项目可用的个人扩展工具服务。',
  },
  'user-skills': {
    label: '个人技能',
    description: '当前用户安装的技能库。',
  },
  'user-agents': {
    label: '个人专属助手',
    description: '当前用户的自定义助手配置。',
  },
  'user-memory': {
    label: '轻量记忆',
    description: '用户记忆、画像、纠偏和近期会话索引。',
  },
  'project-profile': {
    label: 'PROFILE.md',
    description: '项目定位、技术约束、测试命令和团队协作约定。',
  },
  'project-hooks': {
    label: '项目自动化钩子',
    description: '项目统一的检查、验证与审计自动化规则。',
  },
  'project-settings': {
    label: '项目设置',
    description: '项目级配置文件；自动化规则应放在 hooks/hooks.json。',
    warning: '这里的自动化钩子不会被当前加载器读取；请改放到 .code-agent/hooks/hooks.json。',
  },
  'project-mcp': {
    label: '项目 MCP 模板',
    description: '团队共享的扩展工具服务模板。',
  },
  'project-skills': {
    label: '项目技能',
    description: '随项目走的技能模板。',
  },
  'project-agents': {
    label: '项目专属助手',
    description: '随项目走的自定义助手配置。',
  },
  'project-agents-md': {
    label: 'AGENTS.md',
    description: '工作文件夹的协作说明与规则文件。',
  },
  'project-claude-md': {
    label: 'CLAUDE.md',
    description: '兼容 Claude 约定的项目说明文件。',
  },
  'local-mcp': {
    label: '本机 MCP 私有覆盖',
    description: '同一项目里仅保存在本机的凭据、端口和私有地址。',
  },
  'local-claude-settings': {
    label: '本机 Claude 兼容设置',
    description: '兼容 Claude 的本机私有设置；Neo 仅继承部分历史配置。',
    detail: '仅作历史兼容参考，不是通用本机私有层',
  },
  'runtime-app-settings': {
    label: '应用主配置',
    description: '设置界面正在读写的主配置文件。',
  },
  'runtime-db': {
    label: '应用数据库',
    description: '会话、消息、记忆和工具记录的本地数据库。',
  },
  'runtime-browser-profile': {
    label: '托管浏览器独立环境',
    description: '托管浏览器的登录态、缓存与历史记录。',
  },
  'runtime-builtins': {
    label: '内置默认',
    description: '未命中自定义文件时使用的产品默认规则与能力配置。',
  },
};

const ZH_RECOMMENDATION_COPY: Record<string, { label: string; description: string; guidance: string }> = {
  'identity-memory': {
    label: '身份、记忆与个人偏好',
    description: '长期称呼、个人习惯、私人记忆和跨项目默认行为。',
    guidance: '写到用户级；不要放进项目模板或团队仓库。',
  },
  'project-profile-rules': {
    label: '项目画像、规则与团队约定',
    description: '项目事实、技术约定、验证方式和团队协作约束。',
    guidance: '写到项目级；共享前确认没有本机路径、账号和凭据。',
  },
  'mcp-shared-template': {
    label: 'MCP 共享模板',
    description: '团队共用的扩展服务名称、启动方式与基础参数模板。',
    guidance: '模板可以放项目级；密钥、私有地址和本机端口放到本机私有或用户级。',
  },
  'mcp-private-overrides': {
    label: 'MCP 凭据、端口与私有地址',
    description: '个人凭证、本机路径、本地地址、内网地址和私有服务参数。',
    guidance: '写到本机私有覆盖文件或用户级；不要提交到共享仓库。',
  },
  'hooks-automation': {
    label: '自动化钩子与检查命令',
    description: '代码检查、格式整理、验证和本机辅助脚本。',
    guidance: '团队验证动作放项目级；个人自动化放用户级，本机路径放本机私有。',
  },
  'skills-agents': {
    label: '技能、专属助手与工作流模板',
    description: '可复用技能、自定义助手、团队工作流和能力模板。',
    guidance: '团队共用模板放项目级；私人方法、账号和本机路径留在用户级或本机私有。',
  },
  'ui-preferences': {
    label: '界面偏好与最近目录',
    description: '窗口偏好、最近工作文件夹、托管浏览器独立环境、缓存和本地数据库。',
    guidance: '由设置界面自动保存到运行态；不要复制到项目级配置。',
  },
};

const ZH_BROWSER_ROW_LABELS: Record<string, string> = {
  Status: '状态',
  Session: '会话',
  Mode: '模式',
  Provider: '引擎',
  Profile: '独立环境',
  Scope: '范围',
  Account: '账号',
  Lease: '租约',
  Proxy: '代理',
  Bridge: '连接',
  Tab: '标签页',
  Trace: '追踪',
  Recovery: '恢复快照',
  Surface: '桌面通道',
  App: '应用',
  Window: '窗口',
  URL: '网址',
};

const ZH_BROWSER_ROW_VALUES: Record<string, string> = {
  Running: '运行中',
  Stopped: '未运行',
  headless: '后台无窗口',
  visible: '可见窗口',
  Unavailable: '当前不可用',
  'Background AX surface': '后台辅助通道',
  'Background CGEvent surface': '后台事件通道',
  'Manual foreground fallback': '前台人工确认模式',
  'artifact: screenshots': '截图产物',
};

const ZH_PROFILE_MODES: Record<string, string> = {
  persistent: '持久化',
  isolated: '独立隔离',
};

const ZH_ACCOUNT_STATUSES: Record<string, string> = {
  available: '已就绪',
  empty: '暂无登录态',
  account_state_expired: '登录态已过期',
};

const ZH_LEASE_STATUSES: Record<string, string> = {
  active: '有效',
  expired: '已过期',
  released: '已释放',
};

const ZH_BRIDGE_STATUSES: Record<string, string> = {
  unsupported: '暂不支持',
  stopped: '未连接',
  listening: '等待连接',
  connected: '已连接',
  error: '连接异常',
};

const ZH_PROXY_MODES: Record<string, string> = {
  direct: '直连',
  http: 'HTTP 代理',
  socks: 'SOCKS 代理',
};

const REAL_FILENAME_RE = /^[A-Za-z0-9._-]+\.(?:md|json|yaml|yml|toml|db)$/i;

// Protect URLs, file paths (e.g. .code-agent/hooks/hooks.json), and filenames (e.g. settings.json)
// from prose word replacement so actionable paths and links are never corrupted.
const PROTECTED_PATH_OR_URL_RE =
  /https?:\/\/[^\s，。；、）)》」"']+|[~.]?\/[A-Za-z0-9._/@-]+|\.[A-Za-z0-9_-]+\/[A-Za-z0-9._/-]+|[A-Za-z0-9_-]+\/[A-Za-z0-9._/-]+|\b[A-Za-z0-9_-]+\.(?:json|md|markdown|ya?ml|toml|ts|tsx|js|jsx|sh|db)\b/gi;

// Use ASCII-identifier boundaries (?<![A-Za-z0-9_-]) / (?![A-Za-z0-9_-]) instead of \b
// so hyphenated identifiers (e.g. managed-browser) are never split or partially translated.
const ZH_PROSE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/managed-browser-profile/gi, '托管浏览器默认环境'],
  [/(?<![A-Za-z0-9_-])desktop capabilities 未返回/g, '未能获取桌面功能状态'],
  [/桌面\s*runtime(?![A-Za-z0-9_-])/gi, '桌面运行环境'],
  [/(?<![A-Za-z0-9_-])Computer Surface(?![A-Za-z0-9_-])/gi, '本机桌面操作通道'],
  [/(?<![A-Za-z0-9_-])in-app managed browser(?![A-Za-z0-9_-])/gi, '应用内托管浏览器'],
  [/(?<![A-Za-z0-9_-])Managed browser(?![A-Za-z0-9_-])/gi, '托管浏览器'],
  [/(?<![A-Za-z0-9_-])browser session(?![A-Za-z0-9_-])/gi, '浏览器运行状态'],
  [/(?<![A-Za-z0-9_-])working dir(?:ectory)?(?![A-Za-z0-9_-])/gi, '工作文件夹'],
  [/(?<![A-Za-z0-9_-])Settings UI(?![A-Za-z0-9_-])/gi, '设置界面'],
  [/(?<![A-Za-z0-9_-])HTTP API(?![A-Za-z0-9_-])/gi, '本地服务接口'],
  [/(?<![A-Za-z0-9_-])System Chrome via CDP(?![A-Za-z0-9_-])/gi, '本机 Chrome 托管连接'],
  [/(?<![A-Za-z0-9_-])hook parser(?![A-Za-z0-9_-])/gi, '钩子加载器'],
  [/(?<![A-Za-z0-9_-])secretRef(?![A-Za-z0-9_-])/gi, '密钥引用'],
  [/(?<![A-Za-z0-9_-])Local\/User(?![A-Za-z0-9_-])/gi, '本机私有或用户级'],
  [/(?<![A-Za-z0-9_-])User\/Local(?![A-Za-z0-9_-])/gi, '用户级或本机私有'],
  [/(?<![A-Za-z0-9_-])User(?![A-Za-z0-9_-])/g, '用户级'],
  [/(?<![A-Za-z0-9_-])Project(?![A-Za-z0-9_-])/g, '项目级'],
  [/(?<![A-Za-z0-9_-])Local(?![A-Za-z0-9_-])/g, '本机私有'],
  [/(?<![A-Za-z0-9_-])runtime(?![A-Za-z0-9_-])/gi, '运行态'],
  [/(?<![A-Za-z0-9_-])Managed(?![A-Za-z0-9_-])/gi, '托管浏览器'],
  [/(?<![A-Za-z0-9_-])profile(?![A-Za-z0-9_-])/gi, '独立环境'],
  [/(?<![A-Za-z0-9_-])agents?(?![A-Za-z0-9_-])/gi, '助手'],
  [/(?<![A-Za-z0-9_-])Tauri(?![A-Za-z0-9_-])/gi, '桌面版'],
  [/(?<![A-Za-z0-9_-])IPC(?![A-Za-z0-9_-])/g, '应用内通道'],
  [/(?<![A-Za-z0-9_-])CDP(?![A-Za-z0-9_-])/g, '浏览器托管协议'],
  [/(?<![A-Za-z0-9_-])cwd(?![A-Za-z0-9_-])/gi, '工作文件夹'],
  [/(?<![A-Za-z0-9_-])renderer(?![A-Za-z0-9_-])/gi, '界面端'],
  [/(?<![A-Za-z0-9_-])main(?![A-Za-z0-9_-])/gi, '主服务'],
  [/(?<![A-Za-z0-9_-])browser_action(?![A-Za-z0-9_-])/g, '浏览器操作'],
  [/(?<![A-Za-z0-9_-])computer_use(?![A-Za-z0-9_-])/g, '桌面操作'],
  [/(?<![A-Za-z0-9_-])app\/window(?![A-Za-z0-9_-])/g, '应用窗口'],
  [/(?<![A-Za-z0-9_-])endpoint(?![A-Za-z0-9_-])/gi, '服务地址'],
  [/(?<![A-Za-z0-9_-])secret(?![A-Za-z0-9_-])/gi, '密钥'],
  [/(?<![A-Za-z0-9_-])shell(?![A-Za-z0-9_-])/gi, '终端'],
  [/(?<![A-Za-z0-9_-])hooks(?![A-Za-z0-9_-])/gi, '自动化钩子'],
  [/(?<![A-Za-z0-9_-])skills(?![A-Za-z0-9_-])/gi, '技能'],
  [/(?<![A-Za-z0-9_-])fallback(?![A-Za-z0-9_-])/gi, '默认兜底'],
  [/(?<![A-Za-z0-9_-])cache(?![A-Za-z0-9_-])/gi, '缓存'],
  [/(?<![A-Za-z0-9_-])cookies(?![A-Za-z0-9_-])/gi, '登录缓存'],
  [/(?<![A-Za-z0-9_-])legacy(?![A-Za-z0-9_-])/gi, '历史兼容'],
];

function normalizeZhPlainProse(text: string): string {
  const saved: string[] = [];
  let result = text.replace(PROTECTED_PATH_OR_URL_RE, (match) => {
    // Allow prose phrase "app/window" and layer pairs "Local/User" / "User/Local" to be translated.
    if (/^(?:app\/window|local\/user|user\/local)$/i.test(match)) {
      return match;
    }
    const token = `\uE000${saved.length}\uE001`;
    saved.push(match);
    return token;
  });
  for (const [pattern, replacement] of ZH_PROSE_REPLACEMENTS) {
    result = result.replace(pattern, replacement);
  }
  result = result.replace(/([\u4e00-\u9fff])[ \t]+([\u4e00-\u9fff])/g, '$1$2');
  return result.replace(/\uE000(\d+)\uE001/g, (_, idx: string) => saved[Number(idx)] ?? '');
}

function normalizeScopeItemZh(item: ConfigScopeItem): ConfigScopeItem {
  const override = ZH_SCOPE_ITEM_COPY[item.id];
  const label = override?.label ?? (REAL_FILENAME_RE.test(item.label) ? item.label : normalizeZhPlainProse(item.label));
  const description = override?.description ?? normalizeZhPlainProse(item.description);
  const detail = item.detail !== undefined ? (override?.detail ?? normalizeZhPlainProse(item.detail)) : undefined;
  const warning = item.warning !== undefined ? (override?.warning ?? normalizeZhPlainProse(item.warning)) : undefined;
  const path = item.kind === 'runtime' && item.path === 'app bundle' ? '应用内置' : item.path;
  return {
    ...item,
    label,
    description,
    path,
    ...(detail !== undefined ? { detail } : {}),
    ...(warning !== undefined ? { warning } : {}),
  };
}

function normalizeRecommendationZh(rec: ConfigWriteRecommendation): ConfigWriteRecommendation {
  const override = ZH_RECOMMENDATION_COPY[rec.id];
  if (override) {
    return {
      ...rec,
      label: override.label,
      description: override.description,
      guidance: override.guidance,
    };
  }
  return {
    ...rec,
    label: normalizeZhPlainProse(rec.label),
    description: normalizeZhPlainProse(rec.description),
    guidance: normalizeZhPlainProse(rec.guidance),
  };
}

function normalizeFindingZh(finding: ConfigSafetyScanFinding): ConfigSafetyScanFinding {
  if (finding.kind === 'absolute_path') {
    return {
      ...finding,
      label: '本机绝对路径',
      detail: normalizeZhPlainProse(finding.detail),
      recommendation: '共享前改成相对路径、环境变量，或移到本机私有或用户级。',
    };
  }
  if (finding.kind === 'secret') {
    return {
      ...finding,
      label: '疑似密钥或凭据',
      detail: normalizeZhPlainProse(finding.detail),
      recommendation: '不要共享原值；改用环境变量、密钥引用，或放入本机私有配置。',
    };
  }
  if (finding.kind === 'private_endpoint') {
    return {
      ...finding,
      label: '本机或内网地址',
      detail: normalizeZhPlainProse(finding.detail),
      recommendation: '团队共享模板里保留占位符；真实地址放本机私有覆盖。',
    };
  }
  if (finding.kind === 'dangerous_shell') {
    return {
      ...finding,
      label: '高风险终端命令',
      detail: normalizeZhPlainProse(finding.detail),
      recommendation: '共享前改成受限脚本、显式确认动作，或只保留在个人自动化配置中。',
    };
  }
  return {
    ...finding,
    label: normalizeZhPlainProse(finding.label),
    detail: normalizeZhPlainProse(finding.detail),
    recommendation: normalizeZhPlainProse(finding.recommendation),
  };
}

export function normalizeConfigScopeForDisplay(
  summary: ConfigScopeSummary | null,
  language: Language,
  scopeLayers: Record<ConfigScopeLayerId, string>,
): ConfigScopeSummary | null {
  if (!summary || language !== 'zh') return summary;
  return {
    ...summary,
    layers: summary.layers.map((layer) => ({
      ...layer,
      label: scopeLayers[layer.id],
      description: ZH_SCOPE_LAYER_DESCRIPTIONS[layer.id] ?? normalizeZhPlainProse(layer.description),
      items: layer.items.map(normalizeScopeItemZh),
    })),
    writeRecommendations: summary.writeRecommendations.map(normalizeRecommendationZh),
    safetyScan: {
      ...summary.safetyScan,
      findings: summary.safetyScan.findings.map(normalizeFindingZh),
    },
  };
}

const VERBATIM_BROWSER_ROW_LABELS = new Set(['URL', 'Session', 'Tab', 'Window', 'App', 'Trace']);

function normalizeAccountValueZh(value: string): string {
  return value
    .split(' / ')
    .map((part, index) => {
      if (index === 0) return ZH_ACCOUNT_STATUSES[part] ?? part;
      return part
        .replace(/^(\d+)\s*cookies?$/i, '$1 项登录凭证')
        .replace(/^(\d+)\s*origins?$/i, '$1 个站点')
        .replace(/^(\d+)\s*expired$/i, '$1 项已过期');
    })
    .join(' / ');
}

function normalizeProfileValueZh(value: string): string {
  return value
    .split(' / ')
    .map((part, index) => {
      if (index === 0 && ZH_PROFILE_MODES[part]) return ZH_PROFILE_MODES[part];
      if (part === 'managed-browser-profile') return '托管浏览器默认环境';
      return part;
    })
    .join(' / ');
}

function normalizeLeaseValueZh(value: string): string {
  return value
    .split(' / ')
    .map((part, index) => {
      if (index === 0) return ZH_LEASE_STATUSES[part] ?? part;
      const ttlMatch = /^(\d+)s$/.exec(part);
      if (ttlMatch) return `剩余 ${ttlMatch[1]} 秒`;
      return part;
    })
    .join(' / ');
}

function normalizeBridgeValueZh(value: string): string {
  return value
    .split(' / ')
    .map((part, index) => {
      if (index === 0) return ZH_BRIDGE_STATUSES[part] ?? part;
      return part.replace(/^(\d+)\s*tab bridge$/i, '$1 个标签页已桥接');
    })
    .join(' / ');
}

function normalizeProxyValueZh(value: string): string {
  return value
    .split(' / ')
    .map((part, index) => {
      if (index === 0) return ZH_PROXY_MODES[part] ?? part;
      return part.replace(/^bypass\s+(\d+)$/i, '绕过 $1 项');
    })
    .join(' / ');
}

function normalizeScopeValueZh(value: string): string {
  if (ZH_BROWSER_ROW_VALUES[value]) return ZH_BROWSER_ROW_VALUES[value];
  if (value.startsWith('artifact: ')) return `产物目录：${value.slice('artifact: '.length)}`;
  if (value.startsWith('workspace: ')) return `工作文件夹：${value.slice('workspace: '.length)}`;
  return value;
}

function normalizeBrowserRowValueZh(row: BrowserWorkbenchStatusRow): string {
  if (VERBATIM_BROWSER_ROW_LABELS.has(row.label)) {
    return row.value;
  }
  const exact = ZH_BROWSER_ROW_VALUES[row.value];
  if (exact) return exact;
  if (row.label === 'Account') return normalizeAccountValueZh(row.value);
  if (row.label === 'Profile') return normalizeProfileValueZh(row.value);
  if (row.label === 'Lease') return normalizeLeaseValueZh(row.value);
  if (row.label === 'Bridge') return normalizeBridgeValueZh(row.value);
  if (row.label === 'Proxy') return normalizeProxyValueZh(row.value);
  if (row.label === 'Scope') return normalizeScopeValueZh(row.value);
  return normalizeZhPlainProse(row.value);
}

export function normalizeBrowserStatusRowsForDisplay(
  rows: BrowserWorkbenchStatusRow[],
  language: Language,
): BrowserWorkbenchStatusRow[] {
  if (language !== 'zh') return rows;
  return rows.map((row) => ({
    ...row,
    label: ZH_BROWSER_ROW_LABELS[row.label] ?? normalizeZhPlainProse(row.label),
    value: normalizeBrowserRowValueZh(row),
  }));
}

export function normalizeBrowserOperationalHintForDisplay(
  hint: string | null,
  language: Language,
): string | null {
  if (!hint || language !== 'zh') return hint;
  if (hint === 'browser_action 会使用托管浏览器。') {
    return '浏览器操作将使用应用内托管浏览器。';
  }
  if (hint === 'Computer Surface 当前不可用。') {
    return '本机桌面操作通道当前不可用。';
  }
  return normalizeZhPlainProse(hint);
}
