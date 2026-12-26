import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('tool result surfaces', () => {
  it.each([['ToolDetails', 4], ['LiveToolOutput', 1]] as const)(
    '%s uses the theme surface for output boxes',
    (component, count) => {
      const source = readFileSync(
        new URL(
          `../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/${component}.tsx`,
          import.meta.url,
        ),
        'utf8',
      );

      expect(source).not.toContain('bg-gray-900/50');
      expect(source.match(/\bbg-surface\b/g)).toHaveLength(count);
    },
  );
});
