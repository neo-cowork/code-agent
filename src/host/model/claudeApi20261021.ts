import { CLAUDE_API_2026_10_21 } from '../../shared/constants';

export function isClaudeApi20261021Enabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env[CLAUDE_API_2026_10_21.SWITCH_ENV];
  return raw === '1' || raw === 'true';
}

function resolveClaudeApi20261021CompactTriggerTokens(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[CLAUDE_API_2026_10_21.COMPACT_TOKENS_ENV]?.trim();
  if (!raw) return CLAUDE_API_2026_10_21.DEFAULT_COMPACT_TRIGGER_TOKENS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return CLAUDE_API_2026_10_21.DEFAULT_COMPACT_TRIGGER_TOKENS;
  }
  return Math.max(
    CLAUDE_API_2026_10_21.MIN_COMPACT_TRIGGER_TOKENS,
    Math.trunc(parsed),
  );
}

export function buildClaudeApi20261021ContextManagement(
  env: NodeJS.ProcessEnv = process.env,
) {
  return {
    edits: [
      {
        type: CLAUDE_API_2026_10_21.COMPACT_EDIT_TYPE,
        trigger: {
          type: CLAUDE_API_2026_10_21.COMPACT_TRIGGER_TYPE,
          value: resolveClaudeApi20261021CompactTriggerTokens(env),
        },
      },
    ],
  };
}

export function extractAssistantCompactionBlocks(
  message: {
    content?: unknown;
    responsesOutput?: unknown[];
  },
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (!isClaudeApi20261021Enabled(env)) return [];
  const out: string[] = [];
  if (Array.isArray(message.responsesOutput)) {
    for (const item of message.responsesOutput) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (rec.type === 'compaction' && typeof rec.content === 'string' && rec.content.length > 0) {
        out.push(rec.content);
      }
    }
  }
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (!part || typeof part !== 'object') continue;
      const rec = part as Record<string, unknown>;
      if (rec.type === 'compaction') {
        const val = typeof rec.compaction === 'string'
          ? rec.compaction
          : typeof rec.content === 'string'
            ? rec.content
            : '';
        if (val.length > 0) out.push(val);
      }
    }
  }
  return out;
}
