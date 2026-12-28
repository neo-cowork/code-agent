import { getLogMasker, maskSensitiveData } from '../security';
import { canonicalizeCommand } from '../security/canonicalizeCommand';
import { isSensitiveLogKey, redactSecrets } from '../security/secretRedaction';
import { commandMatchesScopedPrefix } from './neoTagToolGuard';
import { isBashToolName, normalizeToolName, sameToolName } from './toolNames';

export function sanitizeToolParams(params: Record<string, unknown>): Record<string, unknown> {
  const redacted = '***REDACTED***';
  const sensitiveContainers = new Set(['header', 'headers', 'env', 'environment']);
  const seen = new WeakSet<object>();

  const sanitizeValue = (value: unknown, key?: string): unknown => {
    const normalizedKey = key?.toLowerCase().replace(/[-_\s]/g, '');
    if (key && (sensitiveContainers.has(normalizedKey || '') || isSensitiveLogKey(key))) {
      return redacted;
    }
    if (typeof value === 'string') {
      const masked = normalizedKey === 'command'
        ? getLogMasker().maskCommand(value)
        : maskSensitiveData(value);
      return redactSecrets(masked);
    }
    if (value === null || value === undefined || typeof value !== 'object') {
      return value;
    }
    if (value instanceof Date) return value.toISOString();
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) {
      const sanitized = value.map((item) => sanitizeValue(item));
      seen.delete(value);
      return sanitized;
    }
    const sanitized = Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([childKey, childValue]) => [childKey, sanitizeValue(childValue, childKey)]),
    );
    seen.delete(value);
    return sanitized;
  };

  return sanitizeValue(params) as Record<string, unknown>;
}

function truncateToolOutput(output: string, maxLength = 1000): string {
  if (output.length > maxLength) {
    return `${output.substring(0, maxLength)}...[truncated]`;
  }
  return output;
}

/** Parameters that say what a call acted on. Any other text a role passes may quote its background materials. */
const AUDIT_TARGET_KEYS = new Set(['action', 'command', 'file_path', 'filename', 'path', 'pattern', 'scope', 'url']);

const omittedText = (value: string) => `[role conversation text omitted: ${value.length} characters]`;

/**
 * Audit files are shared by every chat and outlive a deleted role material. For a role's calls they keep the tool,
 * its target, the outcome and the sizes; the texts themselves stay in that role's own conversation.
 */
export function auditToolTexts(
  privateToRole: boolean,
  call: { input: Record<string, unknown>; output?: string; error?: string; code?: unknown },
): { input: Record<string, unknown>; output?: string; error?: string } {
  const { input, output, error, code } = call;
  if (!privateToRole) return { input, output: output && truncateToolOutput(output), error };
  return {
    input: Object.fromEntries(Object.entries(input).map(([key, value]) => {
      if (AUDIT_TARGET_KEYS.has(key) || value === null || !['string', 'object'].includes(typeof value)) return [key, value];
      return [key, omittedText(typeof value === 'string' ? value : JSON.stringify(value))];
    })),
    output: output && omittedText(output),
    error: error && (typeof code === 'string' ? code : omittedText(error)),
  };
}

// rm 的选项是一串 token（-rfv / -R / --recursive / -fr / -r -f 互为等价写法），不是
// 固定词表——按 `(-r|-rf|-f)` 词表匹配会漏掉等价写法。token = `-<字母簇>` 或
// `--<单词>`（可带 `=值`），后随空白。沿用旧正则的无锚点风格：左侧不加 `\b`，
// 避免把当前判危险的串（如 `confirm /x` 里的 rm 子串）放回安全侧。
// 已知天花板：`--` 结束选项符不是 token（`rm -- /x`、`rm -rf -- /x` 新旧都不命中）；
// `rm -rf/x` 这类选项后无空白的形状新文法不再命中（旧 `\s*` 命中），
// 但 rm 本身会拒绝执行这种非法选项写法，收窄方向无害。带引号目标
// `rm -rf "/x"` 不受影响：canonicalizeCommand 已先剥引号。
const RM_OPTION_TOKEN = String.raw`(?:-[A-Za-z]+|--[A-Za-z][\w-]*(?:=\S+)?)`;
const RM_RECURSIVE_OR_FORCE_TOKEN = String.raw`(?:-[A-Za-z]*[rRf][A-Za-z]*|--recursive|--force)`;
const RM_ABSOLUTE_TARGET = String.raw`(?:${RM_OPTION_TOKEN}\s+)*[/~]`;
// 默认档：rm + 零个或多个选项 token + `/`/`~` 目标 → 危险（裸 `rm /abs/file` 仍命中）。
const RM_ABSOLUTE_DELETE = new RegExp(`rm\\s+${RM_ABSOLUTE_TARGET}`);
// 单文件删除档：同上，但至少一个选项 token 必须是递归/强制（含 r/R/f 的短簇或
// --recursive/--force），否则 `rm /abs/file`、`rm -v /abs/file` 这类普通单文件
// 删除会被误标成不可逆。
const RM_TARGETED_DELETE = new RegExp(
  `rm\\s+(?=(?:${RM_OPTION_TOKEN}\\s+)*${RM_RECURSIVE_OR_FORCE_TOKEN}\\s)${RM_ABSOLUTE_TARGET}`,
);

export function isDangerousCommand(command: string, singleFileDelete = false): boolean {
  const dangerousPatterns = [
    singleFileDelete ? RM_TARGETED_DELETE : RM_ABSOLUTE_DELETE,
    /rm\s+-rf?\s+\*/,
    />\s*\/dev\/sd/,
    /mkfs/,
    /dd\s+if=/,
    /:\(\)\{.*\}/,
    /git\s+push\s+.*--force/,
    /git\s+reset\s+--hard/,
    /chmod\s+-R\s+777/,
    /sudo\s+rm/,
  ];

  const canonical = canonicalizeCommand(command);
  return canonical.parsingFailed
    || dangerousPatterns.some((pattern) => pattern.test(canonical.command));
}

export function toolMatchesPatternSet(
  toolName: string,
  params: Record<string, unknown>,
  patterns: Set<string>,
): boolean {
  if (patterns.size === 0) return false;

  const normalizedToolName = normalizeToolName(toolName);
  for (const candidate of patterns) {
    if (sameToolName(candidate, normalizedToolName)) return true;
  }

  for (const pattern of patterns) {
    const match = pattern.match(/^([A-Za-z][A-Za-z0-9_.:-]*)\(([A-Za-z0-9._/@+-]+):\*\)$/);
    if (!match) continue;

    const [, patternTool, prefix] = match;
    if (!sameToolName(patternTool, normalizedToolName)) continue;
    if (isBashToolName(normalizedToolName)) {
      const command = (params.command as string) || '';
      if (commandMatchesScopedPrefix(command, prefix)) return true;
    }
  }

  return false;
}
