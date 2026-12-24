// ============================================================================
// Secret Redaction - small dependency-free helpers for logs and smoke output
// ============================================================================

import { redactCommandKeywordSecrets, redactCredentialText } from '../../shared/security/secretPatterns';
import type { ToolResult } from '../../shared/contract';

const SENSITIVE_KEY_PARTS = [
  'apikey',
  'api_key',
  'password',
  'passwd',
  'pwd',
  'token',
  'secret',
  'authorization',
  'credential',
  'private',
  'bearer',
  'cookie',
];

export function isSensitiveLogKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, '');
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part.replace(/_/g, '')));
}

export function redactSecrets(value: string): string {
  return redactCredentialText(value, { redacted: '***REDACTED***' });
}

/** 命令行/审批预览专用：在 redactSecrets 之上再掩 password=… / --password … 形态。不要用于工具结果。 */
export function redactCommandSecrets(value: string): string {
  return redactCommandKeywordSecrets(redactSecrets(value), { redacted: '***REDACTED***' });
}

/**
 * 工具结果级脱敏（transcript / 会话落库 / 导出 / 事件流统一入口）。
 *
 * 背景：agent 用 Bash/jq 读 ~/.claude.json 之类的配置文件时，明文 API key 会原样
 * 进入 tool_result，随后扩散到会话 transcript、neo export 与日志。这里只改写
 * output / error 两个文本字段里的密钥形态子串，不动 metadata 结构，也不做整段
 * 替换——正常代码内容不受影响的概率由 secretPatterns 的键/形态约束保证。
 */
export function redactToolResultSecrets(result: ToolResult): ToolResult {
  const output = typeof result.output === 'string' ? redactSecrets(result.output) : result.output;
  const error = typeof result.error === 'string' ? redactSecrets(result.error) : result.error;
  if (output === result.output && error === result.error) {
    return result;
  }
  return { ...result, output, error };
}

type Redactor = (value: string) => string;

function sanitizeWith(redact: Redactor, value: unknown, key?: string): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return key && isSensitiveLogKey(key) ? '***REDACTED***' : redact(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redact(value.message),
      stack: value.stack ? redact(value.stack) : undefined,
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeWith(redact, item));
  }

  const output: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
    output[childKey] = isSensitiveLogKey(childKey)
      ? '***REDACTED***'
      : sanitizeWith(redact, childValue, childKey);
  }
  return output;
}

interface RedactedScopeEntry {
  path: string;
  reason: 'sensitive_key' | 'secret_pattern' | 'host_path';
  critical: boolean;
}

interface BusinessValueSanitizationResult {
  value: unknown;
  redacted: boolean;
  redactedScopes: RedactedScopeEntry[];
  criticalRedacted: boolean;
}

/**
 * Verified benign metric/count field names that legitimately contain a word like
 * `token` / `secret` / `cookie` / `password` when their value is a finite number
 * or boolean (never a string). Examples: `tokenCount`, `totalTokens`,
 * `inputTokens`, `outputTokens`, `tokenBudget`, `secretCount`, `passwordLength`.
 */
const VERIFIED_NUMERIC_METRIC_KEY_RE =
  /^(?:(?:[a-z][a-z0-9]*[_-])*(?:token|tokens)[_-]?(?:count|counts|total|sum|avg|min|max|limit|budget|size|length|len|ratio|rate|percent|pct|bytes|chars|lines|rows|index|offset|ms|sec|seconds|duration|usage|used|spent|remaining|hits|misses)|(?:total|max|min|avg|input|output|prompt|completion|cached|cache|remaining|used|spent|num|count|estimated|original|truncated)[_-]?tokens?|(?:[a-z][a-z0-9]*[_-])*(?:secret|secrets|cookie|cookies|password|credential|credentials|key|keys|private)[_-]?(?:count|counts|length|len))$/i;

/**
 * Keys whose values represent primary business totals/answers/metrics.
 * Masking or altering one of these invalidates business completeness.
 */
const CRITICAL_BUSINESS_KEY_RE =
  /(?:^|[_-])(?:total|sum|amount|balance|count|result|results|value|values|answer|summary|score|metric|price|cost|net|gross|subtotal|revenue|profit|delta|diff|ratio|rate|avg|average|min|max|median|matchingLines|occurrences|tailTotal)$/i;

function isVerifiedNumericMetricKey(key: string): boolean {
  return VERIFIED_NUMERIC_METRIC_KEY_RE.test(key);
}

function isCriticalBusinessKey(key: string | undefined, originalValue: unknown): boolean {
  if (!key) return true; // Root scalar/value itself was redacted.
  if (typeof originalValue === 'number') return true;
  return CRITICAL_BUSINESS_KEY_RE.test(key);
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scrubHostPaths(text: string, hostPaths: readonly string[]): { text: string; changed: boolean } {
  if (!hostPaths.length) return { text, changed: false };
  let current = text;
  let changed = false;
  for (const hostPath of hostPaths) {
    if (!hostPath || hostPath.length < 2) continue;
    const normalized = hostPath.replace(/\/+$/, '');
    if (normalized.length < 2) continue;
    const re = new RegExp(escapeRegExp(normalized), 'g');
    if (re.test(current)) {
      current = current.replace(re, '[HOST_PATH]');
      changed = true;
    }
  }
  return { text: current, changed };
}

function formatChildPath(parentPath: string, key: string | number): string {
  if (typeof key === 'number') return `${parentPath}[${key}]`;
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${parentPath}.${key}` : `${parentPath}[${JSON.stringify(key)}]`;
}

/**
 * Business-value sanitizer for script/program outputs.
 *
 * Unlike `sanitizeLogValue` (which remains strict for logs/audit and redacts keys
 * like `tokenCount` unconditionally), this preserves verified numeric/boolean metric
 * keys (e.g. `tokenCount: 42`) while strictly redacting sensitive keys, secret
 * patterns inside strings, and host paths, and reports every redacted scope and
 * whether a critical business value was altered.
 */
export function sanitizeBusinessValue(
  value: unknown,
  options?: { hostPaths?: readonly string[] },
): BusinessValueSanitizationResult {
  const hostPaths = [...new Set((options?.hostPaths ?? []).filter((p) => typeof p === 'string' && p.length > 1))]
    .sort((a, b) => b.length - a.length);
  const redactedScopes: RedactedScopeEntry[] = [];
  const seen = new WeakSet<object>();

  const record = (path: string, reason: RedactedScopeEntry['reason'], critical: boolean) => {
    redactedScopes.push({ path, reason, critical });
  };

  const walk = (node: unknown, currentPath: string, key?: string): unknown => {
    if (node === null || node === undefined) return node;

    if (key && isSensitiveLogKey(key)) {
      const isAllowedMetric = isVerifiedNumericMetricKey(key)
        && ((typeof node === 'number' && Number.isFinite(node)) || typeof node === 'boolean');
      if (isAllowedMetric) return node;
      record(currentPath, 'sensitive_key', isCriticalBusinessKey(key, node));
      return '***REDACTED***';
    }

    if (typeof node === 'string') {
      let current = redactSecrets(node);
      if (current !== node) {
        record(currentPath, 'secret_pattern', isCriticalBusinessKey(key, node));
      }
      const scrubbed = scrubHostPaths(current, hostPaths);
      if (scrubbed.changed) {
        current = scrubbed.text;
        record(currentPath, 'host_path', false);
      }
      return current;
    }

    if (typeof node !== 'object') return node;
    if (node instanceof Date) return node;
    if (node instanceof Error) {
      const msgRedacted = redactSecrets(node.message);
      if (msgRedacted !== node.message) record(`${currentPath}.message`, 'secret_pattern', true);
      const msgScrubbed = scrubHostPaths(msgRedacted, hostPaths);
      if (msgScrubbed.changed) record(`${currentPath}.message`, 'host_path', false);
      return { name: node.name, message: msgScrubbed.text };
    }
    if (seen.has(node)) return '[Circular]';
    seen.add(node);

    try {
      if (Array.isArray(node)) {
        return node.map((item, idx) => walk(item, formatChildPath(currentPath, idx), undefined));
      }
      const out: Record<string, unknown> = {};
      for (const [childKey, childValue] of Object.entries(node as Record<string, unknown>)) {
        out[childKey] = walk(childValue, formatChildPath(currentPath, childKey), childKey);
      }
      return out;
    } finally {
      seen.delete(node);
    }
  };

  const sanitized = walk(value, '$');
  return {
    value: sanitized,
    redacted: redactedScopes.length > 0,
    redactedScopes,
    criticalRedacted: redactedScopes.some((entry) => entry.critical),
  };
}

/** 通用脱敏（streamSnapshot 恢复快照仍用它：快照可能回灌/重放，保持旧行为）。 */
export function sanitizeLogValue(value: unknown, key?: string): unknown {
  return sanitizeWith(redactSecrets, value, key);
}

/** 纯日志输出专用（logger / logCollector）：额外掩 password=… / --password … 形态。不要用于模型可见内容。 */
export function sanitizeLogOutput(value: unknown, key?: string): unknown {
  return sanitizeWith(redactCommandSecrets, value, key);
}
