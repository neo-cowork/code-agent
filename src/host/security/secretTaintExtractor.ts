// ============================================================================
// Secret Taint Extractor
// ----------------------------------------------------------------------------
// Extracts raw secret values from text (typically tool results / file reads
// BEFORE redaction) so they can be registered in the in-memory HMAC taint
// registry for the owning session.
// ============================================================================

import { secretPatternRegistry } from '../../shared/security/secretPatterns';
import { createLogger } from '../services/infra/logger';
import { getSensitiveDetector } from './sensitiveDetector';
import { registerSessionSecretTaint } from './secretTaintRegistry';

const logger = createLogger('SecretTaintExtractor');

const VALUE_ASSIGNMENT_TYPES = new Set([
  'api_key',
  'aws_secret_key',
  'password',
  'generic_secret',
  'bearer_token',
]);

const ASSIGNMENT_VALUE_PATTERN = /[=:]\s*['"]?([^\s'",;}{]{8,})/;
const BEARER_VALUE_PATTERN = /^bearer\s+([A-Za-z0-9._~+/=-]{8,})$/i;
const SENTINEL = '\u0000__NEO_TAINT_VALUE__\u0000';

function extractViaSharedEntry(match: RegExpExecArray, entry: (typeof secretPatternRegistry)[number]): string | null {
  if (!entry.redact) return match[0];
  const redacted = entry.redact(match, SENTINEL);
  const sentinelIndex = redacted.indexOf(SENTINEL);
  if (sentinelIndex < 0) return match[0];
  const prefix = redacted.slice(0, sentinelIndex);
  const suffix = redacted.slice(sentinelIndex + SENTINEL.length);
  if (!match[0].startsWith(prefix)) return null;
  if (suffix && !match[0].endsWith(suffix)) return null;
  const end = suffix ? match[0].length - suffix.length : match[0].length;
  const value = match[0].slice(prefix.length, end);
  // For prefix-style rules like sk-REDACTED, keep the full token so fragments
  // covering the prefix (e.g. "sk-proj-") stay linked to the real key.
  return entry.maskStyle === 'prefix' && entry.type !== 'bearer_token' ? match[0] : value;
}

export function extractSecretValuesFromText(text: string): string[] {
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | null | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (trimmed.length < 8 || seen.has(trimmed)) return;
    seen.add(trimmed);
    found.push(trimmed);
  };

  for (const entry of secretPatternRegistry) {
    entry.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = entry.pattern.exec(text)) !== null) {
      if (entry.validate && !entry.validate(text, match)) continue;
      if (entry.id === 'pem-private-key') {
        // PEM blocks exceed typical single-token limits; index base64 body lines.
        for (const line of match[0].split(/\r?\n/)) {
          const body = line.trim();
          if (body && !body.startsWith('-----') && body.length >= 16) push(body);
        }
        continue;
      }
      push(extractViaSharedEntry(match, entry));
    }
  }

  try {
    const detector = typeof getSensitiveDetector === 'function' ? getSensitiveDetector() : undefined;
    if (detector && typeof detector.detect === 'function') {
      for (const hit of detector.detect(text).matches) {
        if (hit.type === 'private_key' || hit.type === 'ssh_private_key') {
          for (const line of hit.original.split(/\r?\n/)) {
            const body = line.trim();
            if (body && !body.startsWith('-----') && body.length >= 16) push(body);
          }
          continue;
        }
        const bearerMatch = BEARER_VALUE_PATTERN.exec(hit.original);
        if (bearerMatch) {
          push(bearerMatch[1]);
          continue;
        }
        if (VALUE_ASSIGNMENT_TYPES.has(hit.type)) {
          const assigned = ASSIGNMENT_VALUE_PATTERN.exec(hit.original);
          if (assigned) {
            push(assigned[1]);
            continue;
          }
        }
        push(hit.original);
      }
    }
  } catch (error) {
    // Some isolated unit tests provide a minimal stub for sensitiveDetector.
    logger.warn('sensitiveDetector fallback failed during secret taint extraction', {
      reason: error instanceof Error ? error.name : 'unknown',
    });
  }

  return found;
}

export function recordSecretTaintsFromText(text: string | undefined, sessionId: string | undefined): void {
  if (!text || !sessionId) return;
  for (const secret of extractSecretValuesFromText(text)) {
    registerSessionSecretTaint(sessionId, secret);
  }
}
