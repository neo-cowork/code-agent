import { AntiPatternDetector } from './antiPattern/detector';

// Match the header only. The arguments may be truncated and must never be executed.
export function findTextToolCall(content: string, toolNames: readonly string[]): string | undefined {
  for (const match of content.matchAll(/^[ \t]*Call(?:ing|ed)[ \t]+([^\s(]+)[ \t]*\(/gim)) {
    if (toolNames.includes(match[1])) return match[1];
  }
  // Preserve the existing whole-response check even for tools outside this surface.
  return new AntiPatternDetector().detectFailedToolCallPattern(content, 'explicit-calls')?.toolName;
}
