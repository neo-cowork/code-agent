// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type React from 'react';
import type { AgentListEntry } from '../../../src/shared/contract/agentRegistry';
import { useChatInputAgentCommand } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputAgentCommand';
import { useComposerDraftPersistence } from '../../../src/renderer/components/features/chat/ChatInput/useComposerDraftPersistence';
import {
  COMPOSER_DRAFT_DEBOUNCE_MS,
  composerDraftStorageKey,
  readComposerDraft,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';

const agents: AgentListEntry[] = [
  {
    id: 'muzhi',
    name: '牧之',
    displayName: '牧之',
    description: '整理一周工作并协作复盘。',
    source: 'user',
    modelTier: 'balanced',
    readonly: false,
    tools: [],
  },
  {
    id: 'qinghe',
    name: '青禾',
    displayName: '青禾',
    description: '把零散材料整理成清晰文档。',
    source: 'user',
    modelTier: 'balanced',
    readonly: false,
    tools: [],
  },
];

const SESSION_ID = 'agent-chip-draft-session';
const DRAFT_KEY = composerDraftStorageKey(SESSION_ID, false);
if (!DRAFT_KEY) throw new Error('composer draft key missing');

function keyEvent(init: { key: string; keyCode?: number }) {
  return {
    key: init.key,
    shiftKey: false,
    preventDefault: vi.fn(),
    nativeEvent: {
      isComposing: false,
      keyCode: init.keyCode ?? 0,
    },
  } as unknown as React.KeyboardEvent<HTMLTextAreaElement>;
}

function setupHarness(initialValue: string) {
  const spies = {
    setShowSlashPopover: vi.fn(),
    setSlashFilter: vi.fn(),
    setPendingAgentSelection: vi.fn(),
    setActiveAgentId: vi.fn(),
    dismissAtMention: vi.fn(),
    focusComposer: vi.fn(),
    onComposerDraftDiscarded: vi.fn(),
  };
  const hook = renderHook(() => {
    const [value, setValue] = useState(initialValue);
    useComposerDraftPersistence({
      sessionId: SESSION_ID,
      sessionless: false,
      value,
      setValue,
    });
    const agentCommand = useChatInputAgentCommand({
      value,
      swarmAgents: [],
      agentEntries: agents,
      inputAreaRef: { current: null },
      focusComposer: spies.focusComposer,
      setValue,
      setShowSlashPopover: spies.setShowSlashPopover,
      setSlashFilter: spies.setSlashFilter,
      setPendingAgentSelection: spies.setPendingAgentSelection,
      setActiveAgentId: spies.setActiveAgentId,
      dismissAtMention: spies.dismissAtMention,
      onComposerDraftDiscarded: spies.onComposerDraftDiscarded,
    });
    return { value, setValue, agentCommand };
  });
  return { hook, spies };
}

async function flushDraftDebounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS);
  });
}

describe('useChatInputAgentCommand · chip-opened picker draft preservation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('chip-click expert switch preserves the unsent draft and never persists /agent', async () => {
    const draft = "Send the design review action items to /design";
    const { hook, spies } = setupHarness(draft);
    await flushDraftDebounce();
    expect(readComposerDraft(DRAFT_KEY)).toBe(draft);
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);

    act(() => {
      hook.result.current.agentCommand.openAgentCommand();
    });

    expect(hook.result.current.value).toBe(draft);
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);
    expect(hook.result.current.agentCommand.agentCommandOptions.map((option) => option.id)).toEqual(['muzhi', 'qinghe']);
    await flushDraftDebounce();
    expect(localStorage.getItem(DRAFT_KEY) ?? '').not.toContain('/agent');
    expect(readComposerDraft(DRAFT_KEY)).toBe(draft);

    const qingheIndex = hook.result.current.agentCommand.agentCommandOptions.findIndex((option) => option.id === 'qinghe');
    act(() => {
      hook.result.current.agentCommand.handleAgentCommandOptionSelect(qingheIndex);
    });

    expect(spies.setActiveAgentId).toHaveBeenCalledWith('qinghe');
    expect(spies.setPendingAgentSelection).toHaveBeenCalledWith({
      id: 'qinghe',
      name: '青禾',
      token: '青禾',
      via: 'agent_command',
    });
    expect(hook.result.current.value).toBe(draft);
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);
    await flushDraftDebounce();
    expect(localStorage.getItem(DRAFT_KEY) ?? '').not.toContain('/agent');
    expect(readComposerDraft(DRAFT_KEY)).toBe(draft);
  });

  it.each(['Send the design review notes to /design', '/', '/agent 青禾'])(
    'Escape closes the chip picker without clearing or discarding %j',
    async (draft) => {
      const { hook, spies } = setupHarness(draft);
      await flushDraftDebounce();

      act(() => {
        hook.result.current.agentCommand.openAgentCommand();
      });
      expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);

      const event = keyEvent({ key: 'Escape', keyCode: 27 });
      let handled: boolean | undefined;
      act(() => {
        handled = hook.result.current.agentCommand.handleAutocompleteKeyDown(event);
      });

      expect(handled).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);
      expect(hook.result.current.value).toBe(draft);
      expect(spies.onComposerDraftDiscarded).not.toHaveBeenCalled();
      await flushDraftDebounce();
      expect(readComposerDraft(DRAFT_KEY)).toBe(draft);
    },
  );

  it('typed /agent plus a Chinese expert query still selects on Enter and strips the prefix', () => {
    const { hook, spies } = setupHarness('/agent 青禾');
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);
    expect(hook.result.current.agentCommand.agentCommandOptions.map((option) => option.id)).toEqual(['qinghe']);

    const event = keyEvent({ key: 'Enter', keyCode: 13 });
    let handled: boolean | undefined;
    act(() => {
      handled = hook.result.current.agentCommand.handleAutocompleteKeyDown(event);
    });

    expect(handled).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(spies.setActiveAgentId).toHaveBeenCalledWith('qinghe');
    expect(hook.result.current.value).toBe('');
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);
  });

  it('slash picker handoff from a bare slash trigger still opens through the typed /agent path', () => {
    const { hook } = setupHarness('/');

    act(() => {
      hook.result.current.agentCommand.openAgentCommandFromSlash();
    });

    expect(hook.result.current.value).toBe('/agent ');
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);
  });

  it('chip-click from a leading /agent draft opens the full picker and preserves the entire draft', () => {
    const { hook, spies } = setupHarness('/agent xyzzy please keep this note');

    act(() => {
      hook.result.current.agentCommand.openAgentCommand();
    });
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);
    expect(hook.result.current.agentCommand.agentCommandOptions.map((option) => option.id)).toEqual(['muzhi', 'qinghe']);

    act(() => {
      hook.result.current.agentCommand.handleAgentCommandOptionSelect(1);
    });

    expect(spies.setActiveAgentId).toHaveBeenCalledWith('qinghe');
    expect(hook.result.current.value).toBe('/agent xyzzy please keep this note');
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);
  });

  it('chip-click from a single-token /agent query still opens the full picker', () => {
    const { hook } = setupHarness('/agent 周报');

    act(() => {
      hook.result.current.agentCommand.openAgentCommand();
    });

    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);
    expect(hook.result.current.agentCommand.agentCommandOptions.map((option) => option.id)).toEqual(['muzhi', 'qinghe']);
  });

  it('slash picker handoff after existing text removes only the trailing trigger when an expert is selected', () => {
    const { hook, spies } = setupHarness('整理周五复盘 /选择');

    act(() => {
      hook.result.current.agentCommand.openAgentCommandFromSlash();
    });
    expect(hook.result.current.value).toBe('整理周五复盘 /选择');
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);

    const qingheIndex = hook.result.current.agentCommand.agentCommandOptions.findIndex((option) => option.id === 'qinghe');
    act(() => {
      hook.result.current.agentCommand.handleAgentCommandOptionSelect(qingheIndex);
    });

    expect(spies.setActiveAgentId).toHaveBeenCalledWith('qinghe');
    expect(hook.result.current.value).toBe('整理周五复盘');
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);
  });

  it('direct picker closes when the composer value changes or the user mousedowns outside', () => {
    const draft = 'Close the picker when this draft changes';
    const { hook } = setupHarness(draft);
    act(() => {
      hook.result.current.agentCommand.openAgentCommand();
    });
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);

    act(() => {
      hook.result.current.setValue(`${draft} with more detail`);
    });
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);

    act(() => {
      hook.result.current.agentCommand.openAgentCommand();
    });
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(true);

    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(hook.result.current.agentCommand.isAgentCommandAutocompleteOpen).toBe(false);
  });
});
