import { zh } from '../i18n/zh';

interface McpRecoverySource {
  id?: string;
  label?: string;
  error?: string;
  blockedReason?: {
    code?: string;
    detail?: string;
    hint?: string;
  };
}

const MCP_AUTH_FAILURE_PATTERNS = [
  /invalid[_\s-]?token/i,
  /authentication failed/i,
  /authorization failed/i,
  /unauthori[sz]ed/i,
  /\b401\b/,
  /bearer token/i,
  /access token.*(?:expired|invalid|revoked|unrecognized)/i,
  /token.*(?:expired|invalid|revoked|unrecognized|no longer recognized)/i,
  /oauth.*(?:expired|invalid|revoked|unrecognized|reauthori[sz]e)/i,
  /no longer recognized/i,
];

function stringifyRecoverySource(source: unknown): string {
  if (!source) {
    return '';
  }

  if (typeof source === 'string') {
    return source;
  }

  if (source instanceof Error) {
    return [source.name, source.message, source.stack].filter(Boolean).join('\n');
  }

  try {
    return JSON.stringify(source);
  } catch {
    return String(source);
  }
}

export function isMcpAuthenticationFailure(...sources: unknown[]): boolean {
  const text = sources.map(stringifyRecoverySource).join('\n');
  return MCP_AUTH_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
}

function isTavilyMcpServer(source: Pick<McpRecoverySource, 'id' | 'label'>): boolean {
  return /\btavily\b/i.test([source.id, source.label].filter(Boolean).join(' '));
}

export function getMcpAuthenticationRecoveryMessage(
  source: McpRecoverySource,
  copy = zh.capabilitySheet.quick,
): string {
  const message = isTavilyMcpServer(source) ? copy.tavily : copy.expired;
  return message.replace('{name}', source.label || source.id || copy.service);
}

export function getMcpAuthenticationRecoveryShortHint(
  source: McpRecoverySource,
  copy = zh.capabilitySheet.quick,
): string {
  return isTavilyMcpServer(source) ? copy.tavilyReauthHint : copy.reauthHint;
}
