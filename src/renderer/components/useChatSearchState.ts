import { useCallback, useEffect, useState } from 'react';
import type { SearchMatch } from './features/chat/ChatSearchBar';

export function useChatSearchState(currentSessionId: string | null | undefined) {
  const [showSearch, setShowSearch] = useState(false);
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [searchSeedQuery, setSearchSeedQuery] = useState('');
  const [searchSeedMatch, setSearchSeedMatch] = useState<SearchMatch | undefined>(undefined);
  const handleSearchMatchesChange = useCallback((matches: SearchMatch[], activeIdx: number) => {
    setSearchMatches(matches);
    setActiveMatchIndex(activeIdx);
  }, []);

  const handleActiveMatchChange = useCallback((activeIdx: number) => {
    setActiveMatchIndex(activeIdx);
  }, []);

  useEffect(() => {
    setShowSearch(false);
    setSearchMatches([]);
    setActiveMatchIndex(0);
    setSearchSeedQuery('');
    setSearchSeedMatch(undefined);
  }, [currentSessionId]);

  return { showSearch, setShowSearch, searchMatches, setSearchMatches, activeMatchIndex, setActiveMatchIndex, searchSeedQuery, setSearchSeedQuery, searchSeedMatch, setSearchSeedMatch, handleSearchMatchesChange, handleActiveMatchChange };
}
