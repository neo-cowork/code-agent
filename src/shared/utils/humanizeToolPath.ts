// 把「host 已确认落在真实上传 / 临时根下」的路径显示成「位置词 + 子路径」；
// 非上传/临时路径在开启 shorten 选项时走安全简写（工作区 ./、家目录 ~/、其余绝对路径 …/上级/文件名），
// 含 `..` 段的路径一律原样返回，永不隐藏穿越。无 os/fs 依赖。

export type ToolPathLocale = 'zh' | 'en';

/** host 对一条路径的分类结论：kind 与根之后的子路径。path 为被分类的原始串，用于核对。 */
export interface ToolPathDisplay {
  path: string;
  kind: 'upload' | 'temp';
  rest: string;
}

export interface HumanizeToolPathOptions {
  /** 非上传/临时路径是否默认简写（审批卡配合可点击展开完整路径使用）。 */
  shorten?: boolean;
  workspaceRoot?: string | null;
  homeDir?: string | null;
}

const PLACE_WORDS: Record<ToolPathLocale, { temp: string; upload: string }> = {
  zh: { temp: '临时文件：', upload: '你上传的文件：' },
  en: { temp: 'Temporary file: ', upload: 'Your uploaded file: ' },
};

function trimTrailingSeparators(value: string): string {
  const trimmed = value.replace(/[/\\]+$/u, '');
  return trimmed || value;
}

function abbreviateRelative(prefix: string, rest: string, sep: string): string {
  const segments = rest.split(/[/\\]+/u).filter(Boolean);
  if (segments.length <= 3) return `${prefix}${segments.join(sep)}`;
  return `${prefix}…${sep}${segments.slice(-2).join(sep)}`;
}

function shortenNonSpecialPath(raw: string, options: HumanizeToolPathOptions): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';

  const workspaceRoot = options.workspaceRoot ? trimTrailingSeparators(options.workspaceRoot.trim()) : '';
  if (workspaceRoot && workspaceRoot !== '/' && workspaceRoot !== '\\') {
    if (trimmed === workspaceRoot || trimmed === `${workspaceRoot}/` || trimmed === `${workspaceRoot}\\`) return './';
    for (const rootSep of ['/', '\\']) {
      if (trimmed.startsWith(workspaceRoot + rootSep)) {
        const rest = trimmed.slice(workspaceRoot.length + 1).replace(/[/\\]+$/u, '');
        return rest ? abbreviateRelative(`.${sep}`, rest, sep) : `.${sep}`;
      }
    }
  }

  const homeDir = options.homeDir ? trimTrailingSeparators(options.homeDir.trim()) : '';
  if (homeDir && homeDir !== '/' && homeDir !== '\\' && !/^[A-Za-z]:$/u.test(homeDir)) {
    if (trimmed === homeDir || trimmed === `${homeDir}/` || trimmed === `${homeDir}\\`) return '~';
    for (const rootSep of ['/', '\\']) {
      if (trimmed.startsWith(homeDir + rootSep)) {
        const rest = trimmed.slice(homeDir.length + 1).replace(/[/\\]+$/u, '');
        return rest ? abbreviateRelative(`~${sep}`, rest, sep) : '~';
      }
    }
  }

  if (!/^(?:\/|[A-Za-z]:[\\/]|\\\\)/u.test(trimmed)) return raw;
  const segments = trimmed.split(/[/\\]+/u).filter(Boolean);
  if (segments.length <= 4) return raw;
  if (trimmed.startsWith('\\\\')) {
    return `\\\\${segments.slice(0, 2).join('\\')}\\…\\${segments.slice(-2).join('\\')}`;
  }
  if (/^[A-Za-z]:/u.test(trimmed)) {
    return `${segments.slice(0, 2).join(sep)}${sep}…${sep}${segments.slice(-2).join(sep)}`;
  }
  return `/${segments.slice(0, 2).join(sep)}${sep}…${sep}${segments.slice(-2).join(sep)}`;
}

export function humanizeToolPath(
  raw: string,
  locale: ToolPathLocale,
  display?: ToolPathDisplay,
  options?: HumanizeToolPathOptions,
): string {
  if (raw.split(/[\\/]/u).includes('..')) return raw;
  if (display?.path === raw && display.rest) {
    return `${PLACE_WORDS[locale][display.kind]}${display.rest}`;
  }
  if (options?.shorten) {
    return shortenNonSpecialPath(raw, options);
  }
  return raw;
}
