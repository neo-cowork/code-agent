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

function sanitizeWith(redact: Redactor, value: unknown, key?: string, seen = new WeakSet<object>()): unknown {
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

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeWith(redact, item, undefined, seen));
    }

    const output: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      output[childKey] = isSensitiveLogKey(childKey)
        ? '***REDACTED***'
        : sanitizeWith(redact, childValue, childKey, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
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
 * Normalized words whose presence in a key name (camelCase, snake_case, or kebab-case)
 * marks the field as a primary business total/metric/answer. Masking or rewriting it
 * (including host-path rewrites or string-typed counts) invalidates completeness.
 */
const CRITICAL_BUSINESS_WORDS = new Set([
  'total',
  'totals',
  'sum',
  'amount',
  'balance',
  'count',
  'counts',
  'result',
  'results',
  'value',
  'values',
  'answer',
  'answers',
  'summary',
  'score',
  'metric',
  'metrics',
  'price',
  'cost',
  'net',
  'gross',
  'subtotal',
  'revenue',
  'profit',
  'delta',
  'diff',
  'ratio',
  'rate',
  'avg',
  'average',
  'min',
  'max',
  'median',
  'occurrences',
  '合计',
  '总计',
]);

export function splitKeyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9\p{Script=Han}]+/u)
    .filter(Boolean);
}

function isVerifiedNumericMetricKey(key: string): boolean {
  return VERIFIED_NUMERIC_METRIC_KEY_RE.test(key);
}

export function isCriticalBusinessKey(key: string | undefined, originalValue: unknown, isRoot = false): boolean {
  if (isRoot) return true; // Root scalar/value itself was redacted.
  if (typeof originalValue === 'number') return true;
  if (!key) return false;
  return splitKeyWords(key).some((word) => CRITICAL_BUSINESS_WORDS.has(word));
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
 * patterns and host paths in both object keys and values, and reports every redacted
 * scope (using scrubbed paths) and whether a critical business value was altered.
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

  const scrubObjectKey = (rawKey: string): {
    safeKey: string;
    secretChanged: boolean;
    hostPathChanged: boolean;
  } => {
    const afterSecrets = redactSecrets(rawKey);
    const secretChanged = afterSecrets !== rawKey;
    const scrubbed = scrubHostPaths(afterSecrets, hostPaths);
    return {
      safeKey: scrubbed.text,
      secretChanged,
      hostPathChanged: scrubbed.changed,
    };
  };

  const walk = (node: unknown, currentPath: string, key: string | undefined, inCritical: boolean, isRoot: boolean): unknown => {
    if (node === null || node === undefined) return node;
    const nodeCritical = inCritical || isCriticalBusinessKey(key, node, isRoot);

    if (key && isSensitiveLogKey(key)) {
      // Only finite numbers and booleans qualify as verified numeric/flag metrics;
      // string values (including numeric strings like `tokenCount: '1234'`) are masked
      // and critical metric keys downgrade completeness.
      const isAllowedMetric = isVerifiedNumericMetricKey(key)
        && ((typeof node === 'number' && Number.isFinite(node)) || typeof node === 'boolean');
      if (isAllowedMetric) return node;
      record(currentPath, 'sensitive_key', nodeCritical);
      return '***REDACTED***';
    }

    if (typeof node === 'string') {
      let current = redactSecrets(node);
      if (current !== node) {
        record(currentPath, 'secret_pattern', nodeCritical);
      }
      const scrubbed = scrubHostPaths(current, hostPaths);
      if (scrubbed.changed) {
        current = scrubbed.text;
        record(currentPath, 'host_path', nodeCritical);
      }
      return current;
    }

    if (typeof node !== 'object') return node;
    if (node instanceof Date) return node;
    if (node instanceof Error) {
      const msgRedacted = redactSecrets(node.message);
      if (msgRedacted !== node.message) record(`${currentPath}.message`, 'secret_pattern', true);
      const msgScrubbed = scrubHostPaths(msgRedacted, hostPaths);
      if (msgScrubbed.changed) record(`${currentPath}.message`, 'host_path', true);
      return { name: node.name, message: msgScrubbed.text };
    }
    if (seen.has(node)) return '[Circular]';
    seen.add(node);

    try {
      if (Array.isArray(node)) {
        return node.map((item, idx) => walk(item, formatChildPath(currentPath, idx), undefined, nodeCritical, false));
      }
      // Object.fromEntries keeps an own `__proto__` key; assignment would drop it.
      const out: Array<[string, unknown]> = [];
      const usedKeys = new Set<string>();
      for (const [childKey, childValue] of Object.entries(node as Record<string, unknown>)) {
        const keyCheck = scrubObjectKey(childKey);
        let finalKey = keyCheck.safeKey;
        if (usedKeys.has(finalKey)) {
          let suffix = 2;
          while (usedKeys.has(`${finalKey}#${suffix}`)) suffix += 1;
          finalKey = `${finalKey}#${suffix}`;
        }
        usedKeys.add(finalKey);
        const childPath = formatChildPath(currentPath, finalKey);
        const childCritical = inCritical || isCriticalBusinessKey(finalKey, childValue, false);
        if (keyCheck.secretChanged) {
          record(childPath, 'secret_pattern', inCritical);
        }
        if (keyCheck.hostPathChanged) {
          record(childPath, 'host_path', inCritical);
        }
        out.push([finalKey, walk(childValue, childPath, finalKey, childCritical, false)]);
      }
      return Object.fromEntries(out);
    } finally {
      seen.delete(node);
    }
  };

  const sanitized = walk(value, '$', undefined, false, true);
  return {
    value: sanitized,
    redacted: redactedScopes.length > 0,
    redactedScopes,
    criticalRedacted: redactedScopes.some((entry) => entry.critical),
  };
}

/**
 * Rewrite every string and key of a JSON-like value field by field, reporting each changed path.
 * Keys that become equal after the rewrite get a `#n` suffix, so no field is lost.
 */
export function rewriteBusinessStrings(
  value: unknown,
  sanitizeStr: (text: string) => string,
  record: (path: string, critical: boolean) => void,
  path: string,
  critical: boolean,
  onKey?: (original: string, sanitized: string) => void,
): unknown {
  if (typeof value === 'string') {
    const cleaned = sanitizeStr(value);
    if (cleaned !== value) record(path, critical);
    return cleaned;
  }
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item, index) => rewriteBusinessStrings(
      item, sanitizeStr, record, formatChildPath(path, index), critical,
    ));
  }
  const out = new Map<string, unknown>();
  for (const [key, child] of Object.entries(value)) {
    const cleanKey = sanitizeStr(key);
    let finalKey = cleanKey;
    for (let suffix = 2; out.has(finalKey); suffix++) finalKey = `${cleanKey}#${suffix}`;
    const childPath = formatChildPath(path, finalKey);
    // The root object is a container, not itself a critical field. Named
    // critical fields, however, retain their classification in descendants.
    const childCritical = (path !== '$' && critical) || isCriticalBusinessKey(key, child);
    if (finalKey !== key) record(childPath, childCritical);
    onKey?.(key, finalKey);
    out.set(finalKey, rewriteBusinessStrings(child, sanitizeStr, record, childPath, childCritical));
  }
  return Object.fromEntries(out);
}

/** 通用脱敏（streamSnapshot 恢复快照仍用它：快照可能回灌/重放，保持旧行为）。 */
export function sanitizeLogValue(value: unknown, key?: string): unknown {
  return sanitizeWith(redactSecrets, value, key);
}

/** 纯日志输出专用（logger / logCollector）：额外掩 password=… / --password … 形态。不要用于模型可见内容。 */
export function sanitizeLogOutput(value: unknown, key?: string): unknown {
  return sanitizeWith(redactCommandSecrets, value, key);
}
