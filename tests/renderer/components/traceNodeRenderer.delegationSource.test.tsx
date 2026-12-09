// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import type { TraceNode } from '../../../src/shared/contract/trace';

const locale = vi.hoisted(() => ({ language: 'en' as 'en' | 'zh' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: locale.language === 'en' ? en : zh, language: locale.language }) };
});

const user: TraceNode = {
  id: 'message-1', type: 'user', content: 'Add milk to the list.', timestamp: 1,
};

describe('delegated user bubble', () => {
  it.each([
    ['zh', '来自「Weekend plans」的委托'],
    ['en', 'Delegated from “Weekend plans”'],
  ] as const)('renders the %s provenance above the original message', (language, label) => {
    locale.language = language;
    const node = { ...user, metadata: { delegationSource: { sessionId: 'origin', title: 'Weekend plans' } } };
    const html = renderToStaticMarkup(<TraceNodeRenderer node={node} />);
    expect(html).toContain('data-testid="delegation-source-label"');
    expect(html).toContain(label);
    expect(html).toContain(user.content);
    expect(html.indexOf(label)).toBeLessThan(html.indexOf(user.content));
  });

  it('ordinary user messages render without a delegation label', () => {
    const html = renderToStaticMarkup(<TraceNodeRenderer node={user} />);
    expect(html).toContain(user.content);
    expect(html).not.toContain('delegation-source-label');
  });
});
