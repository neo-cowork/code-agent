// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useChatSearchState } from '../../../src/renderer/components/useChatSearchState';

it('keeps search on rerender, clears it on a session switch and accepts the new jump', () => {
  const { result, rerender } = renderHook(id => useChatSearchState(id), { initialProps: 'one' });
  act(() => {
    result.current.setShowSearch(true);
    result.current.setSearchSeedQuery('old');
    result.current.handleActiveMatchChange(3);
  });
  rerender('one');
  expect(result.current.searchSeedQuery).toBe('old');
  rerender('two');
  expect(result.current.showSearch).toBe(false);
  expect(result.current.searchSeedQuery).toBe('');
  expect(result.current.activeMatchIndex).toBe(0);
  act(() => result.current.setSearchSeedQuery('new'));
  expect(result.current.searchSeedQuery).toBe('new');
});
