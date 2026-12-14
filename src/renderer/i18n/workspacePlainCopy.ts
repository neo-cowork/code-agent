import type {
  ConfigScopeLayerId,
  ConfigScopeSummary,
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
      items: layer.items.map((item) =>
        item.kind === 'runtime' && item.path === 'app bundle' ? { ...item, path: '应用内置' } : item,
      ),
    })),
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
