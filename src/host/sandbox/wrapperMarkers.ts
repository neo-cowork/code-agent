// Markers that identify a sandbox-wrapped command line (internal, never user-facing).
export const NPM_SANDBOX_TEMP_PREFIX = 'neo-npm-';

const SANDBOX_WRAPPER_MARKERS = ['sandbox-exec', NPM_SANDBOX_TEMP_PREFIX, 'bwrap '] as const;

export function looksSandboxWrapped(text: string): boolean {
  return SANDBOX_WRAPPER_MARKERS.some((marker) => text.includes(marker));
}

/**
 * 拼成一条 shell 命令，参数一律用单引号原样保留。shell-quote 遇到同时含 `'` 和 `!` 的参数会写成
 * 双引号里的 `\!`，/bin/sh 不去掉那个反斜杠，`python3 -c 'a != b'` 一进沙盒就语法错误。
 */
export function quoteArgs(args: readonly string[]): string {
  return args.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)).join(' ');
}
