// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SessionItem } from '../../../src/shared/contract/sessionItem';

const answer = '1. **关键数字一致**：24 条导入流程。\n2. 标题改成 `云桥项目一页简报`。\n\n## 结论\n\n可以发给经理。';
const item: SessionItem = {
  id: 'item', sessionId: 'session', title: '周报简报', sourceId: 'source', sourceText: '整理成 **一页** 简报', expected: ['brief.md'],
  status: 'delivered', version: 2, versions: [{ id: 'v1', startedAt: 1, source: 'run', files: [], text: answer }],
};
vi.mock('../../../src/renderer/services/typedInvoke', async original => ({
  ...await original<object>(), typedInvokeDomain: vi.fn(async () => ({ success: true, data: [item] })),
}));
vi.mock('../../../src/renderer/services/ipcService', () => {
  const service = { on: vi.fn(() => () => undefined), invoke: vi.fn(), invokeDomain: vi.fn() };
  return { default: service, ipcService: service };
});

import { SessionItemCards } from '../../../src/renderer/components/features/background/SessionItemCards';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

afterEach(cleanup);

it('shows a text answer formatted, without the marks the model wrote, and the request word for word', async () => {
  useSessionStore.setState({ currentSessionId: 'session' });
  const view = render(<SessionItemCards />);
  fireEvent.click(await view.findByRole('button', { name: /周报简报/ }));
  const strong = await view.findByText('关键数字一致');
  expect(strong.tagName).toBe('STRONG');
  expect(view.getByRole('heading', { name: '结论' })).toBeTruthy();
  const version = strong.closest('[data-testid="item-answer"]');
  expect(version?.textContent).toContain('可以发给经理。');
  expect(version?.textContent).not.toMatch(/\*\*|##|`/);
  // The request is a quotation of the user, so nothing in it is interpreted.
  expect(view.getByText(/整理成 \*\*一页\*\* 简报/)).toBeTruthy();
});
