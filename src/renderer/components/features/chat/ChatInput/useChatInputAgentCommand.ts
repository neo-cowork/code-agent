import { useCallback, useEffect, useMemo, useState } from 'react';
import { selectComposerExpert } from './selectComposerExpert';
import type React from 'react';
import type { ComposerAgentSelection } from '@shared/contract/conversationEnvelope';
import type { InputAreaRef } from './InputArea';
import {
  applyAgentMentionSuggestion,
  getLeadingAgentMentionAutocomplete,
  removeTrailingAgentMentionQuery,
} from './agentMentionRouting';
import {
  getAgentCommandOptions,
  getAgentSlashCommandQuery,
  removeLeadingAgentCommandTrigger,
} from './agentCommand';
import { removeTrailingSlashToken } from './slashPickerModel';
import { isImeKeyEvent, useImeCompositionRef } from './imeCompositionGuard';

export interface UseChatInputAgentCommandParams {
  /** 当前输入框文本（组件持有，单向喂入）。 */
  value: string;
  /** Swarm agent 列表（@ mention 自动补全数据源）。 */
  swarmAgents: Parameters<typeof getLeadingAgentMentionAutocomplete>[1];
  /** Agent 注册表条目（/agent 命令自动补全数据源）。 */
  agentEntries: Parameters<typeof getAgentCommandOptions>[0];
  /** 输入框 imperative ref（聚焦用）。 */
  inputAreaRef: React.RefObject<InputAreaRef | null>;
  /** 下一帧聚焦输入框（全组件共用，组件持有）。 */
  focusComposer: () => void;
  setValue: React.Dispatch<React.SetStateAction<string>>;
  setShowSlashPopover: React.Dispatch<React.SetStateAction<boolean>>;
  setSlashFilter: React.Dispatch<React.SetStateAction<string>>;
  setPendingAgentSelection: React.Dispatch<React.SetStateAction<ComposerAgentSelection | null>>;
  setActiveAgentId: (id: string | null) => void;
  /** agent 行（swarm/专家）打开时关掉 @ 引用搜索：二者互斥，晚到的专家列表不能留着搜索计时器/面板。 */
  dismissAtMention: () => void;
  /** Escape 清空输入框时丢掉失败重发 pending id。 */
  onComposerDraftDiscarded?: () => void;
}

/**
 * ChatInput 的 agent 自动补全单元：@ mention 与 /agent 命令的
 * state（选中索引 / 已 dismiss 值）、派生数据、键盘导航与选择 handler。
 */
export function useChatInputAgentCommand(params: UseChatInputAgentCommandParams) {
  const {
    value,
    swarmAgents,
    agentEntries,
    inputAreaRef,
    focusComposer,
    setValue,
    setShowSlashPopover,
    setSlashFilter,
    setPendingAgentSelection,
    setActiveAgentId,
    dismissAtMention,
    onComposerDraftDiscarded,
  } = params;

  const isComposingRef = useImeCompositionRef();

  const [selectedAgentMentionIndex, setSelectedAgentMentionIndex] = useState(0);
  const [selectedAgentCommandIndex, setSelectedAgentCommandIndex] = useState(0);
  const [dismissedAgentAutocompleteValue, setDismissedAgentAutocompleteValue] = useState<string | null>(null);
  const [picker, setPicker] = useState<{
    value: string;
    source: 'chip' | 'slash' | 'dismissed';
  } | null>(null);

  // @neo 已从 composer 入口移除（2026-07-29 拍板）：不再加载 topic 目录做续接候选，
  // mention 面板只列 swarm agents（工作卡/续接改从 Neo 协同页发起）。
  const agentMentionAutocomplete = useMemo(
    () => getLeadingAgentMentionAutocomplete(value, swarmAgents, undefined, undefined, agentEntries),
    [swarmAgents, agentEntries, value],
  );

  const isAgentMentionAutocompleteOpen = Boolean(
    agentMentionAutocomplete
    && agentMentionAutocomplete.matches.length > 0
    && dismissedAgentAutocompleteValue !== value,
  );
  useEffect(() => {
    if (isAgentMentionAutocompleteOpen) dismissAtMention();
  }, [isAgentMentionAutocompleteOpen, dismissAtMention]);
  const agentSlashCommandQuery = useMemo(() => getAgentSlashCommandQuery(value), [value]);
  const pickerSource = picker?.value === value ? picker.source : undefined;
  const isDirectPickerOpen = pickerSource === 'chip' || pickerSource === 'slash';
  const agentCommandQuery = isDirectPickerOpen ? '' : agentSlashCommandQuery;
  const agentCommandOptions = useMemo(
    () => agentCommandQuery === null || pickerSource === 'dismissed'
      ? []
      : getAgentCommandOptions(agentEntries, agentCommandQuery),
    [agentEntries, agentCommandQuery, pickerSource],
  );
  const isAgentCommandAutocompleteOpen = agentCommandOptions.length > 0;

  useEffect(() => {
    if (picker && picker.value !== value) setPicker(null);
  }, [picker, value]);

  const closeDirectPicker = useCallback(() => {
    // A preserved /agent draft would otherwise reopen its typed picker immediately.
    setPicker(pickerSource === 'chip' && agentSlashCommandQuery !== null
      ? { value, source: 'dismissed' }
      : null);
  }, [agentSlashCommandQuery, pickerSource, value]);

  useEffect(() => {
    if (!isDirectPickerOpen) return;
    const closeWhenOutside = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(
        '[data-agent-command-autocomplete], [data-testid="chat-input-agent-chip-group"]',
      )) {
        return;
      }
      closeDirectPicker();
    };
    document.addEventListener('mousedown', closeWhenOutside);
    return () => document.removeEventListener('mousedown', closeWhenOutside);
  }, [closeDirectPicker, isDirectPickerOpen]);

  useEffect(() => {
    setSelectedAgentMentionIndex(0);
    if (dismissedAgentAutocompleteValue && dismissedAgentAutocompleteValue !== value) {
      setDismissedAgentAutocompleteValue(null);
    }
  }, [agentMentionAutocomplete?.query, agentMentionAutocomplete?.matches.length, dismissedAgentAutocompleteValue, value]);

  useEffect(() => {
    setSelectedAgentCommandIndex(0);
  }, [agentSlashCommandQuery, agentCommandOptions.length]);

  const handleAgentMentionSelect = useCallback((rowId: string) => {
    const row = agentMentionAutocomplete?.matches.find((item) => item.id === rowId);
    if (row?.kind === 'expert' && row.expertId) {
      // 专家行：与 /agent 面板同口径——chip 立即生效，@query 文本清掉，不写 swarm token / targetAgentIds
      selectComposerExpert(row.expertId, setActiveAgentId);
      setPendingAgentSelection({
        id: row.expertId,
        name: row.expertName ?? row.name,
        token: row.expertToken ?? row.id,
        via: 'agent_command',
      });
      setValue((prev) => removeTrailingAgentMentionQuery(prev));
      setDismissedAgentAutocompleteValue(null);
      requestAnimationFrame(() => inputAreaRef.current?.focus());
      return;
    }
    // @neo 工作卡/续接候选已从面板移除（2026-07-29），这里只处理普通 agent mention
    const agent = swarmAgents.find((item) => item.id === rowId);
    if (!agent) return;
    setValue((prev) => applyAgentMentionSuggestion(prev, agent));
    setDismissedAgentAutocompleteValue(null);
    inputAreaRef.current?.focus();
  }, [agentMentionAutocomplete, inputAreaRef, setActiveAgentId, setPendingAgentSelection, setValue, swarmAgents]);

  const openAgentCommand = useCallback(() => {
    setShowSlashPopover(false);
    setSlashFilter('');
    setSelectedAgentCommandIndex(0);
    setPicker({ value, source: 'chip' });
    focusComposer();
  }, [focusComposer, setSlashFilter, setShowSlashPopover, value]);

  const openAgentCommandFromSlash = useCallback(() => {
    setShowSlashPopover(false);
    setSlashFilter('');
    setSelectedAgentCommandIndex(0);
    if (/^\s*\/(?:a(?:g(?:e(?:n(?:t)?)?)?)?)?\s*$/i.test(value)) {
      setPicker(null);
      setDismissedAgentAutocompleteValue(null);
      setValue('/agent ');
    } else {
      setPicker({ value, source: 'slash' });
    }
    focusComposer();
  }, [focusComposer, setSlashFilter, setShowSlashPopover, setValue, value]);

  const handleAgentCommandOptionSelect = useCallback((index: number) => {
    const option = agentCommandOptions[index];
    if (!option) return;
    // 面板已无 Default 项（2026-07-29 起）；恢复默认路由 = 删掉底栏专家 chip。
    if (!option.id) return;
    selectComposerExpert(option.id, setActiveAgentId);
    setPendingAgentSelection({
      id: option.id,
      name: agentEntries.find((entry) => entry.id === option.id)?.displayName || option.name || option.id,
      token: option.token,
      via: 'agent_command',
    });
    if (isDirectPickerOpen) closeDirectPicker();
    if (pickerSource !== 'chip') {
      setValue((prev) => {
        const withoutLeadingAgentCommand = removeLeadingAgentCommandTrigger(prev);
        if (withoutLeadingAgentCommand !== prev) return withoutLeadingAgentCommand;
        return pickerSource === 'slash' ? removeTrailingSlashToken(prev) : prev;
      });
    }
    setSelectedAgentCommandIndex(index);
    requestAnimationFrame(() => inputAreaRef.current?.focus());
  }, [agentCommandOptions, agentEntries, closeDirectPicker, inputAreaRef, isDirectPickerOpen, pickerSource, setActiveAgentId, setPendingAgentSelection, setValue]);

  const handleAutocompleteKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (isAgentCommandAutocompleteOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedAgentCommandIndex((prev) => (prev + 1) % agentCommandOptions.length);
        return true;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedAgentCommandIndex((prev) => (
          prev === 0 ? agentCommandOptions.length - 1 : prev - 1
        ));
        return true;
      }

      // IME 组合中的 Enter 是确认候选词，不是选择面板项（keyCode 229 + 组合态 ref 双保险）
      if (((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') && !isImeKeyEvent(e.nativeEvent, isComposingRef)) {
        e.preventDefault();
        handleAgentCommandOptionSelect(selectedAgentCommandIndex);
        return true;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (isDirectPickerOpen) {
          closeDirectPicker();
        } else {
          setValue('');
          onComposerDraftDiscarded?.();
        }
        return true;
      }
    }

    if (!isAgentMentionAutocompleteOpen || !agentMentionAutocomplete) {
      return false;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedAgentMentionIndex((prev) => (prev + 1) % agentMentionAutocomplete.matches.length);
      return true;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedAgentMentionIndex((prev) => (
        prev === 0 ? agentMentionAutocomplete.matches.length - 1 : prev - 1
      ));
      return true;
    }

    if (((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') && !isImeKeyEvent(e.nativeEvent, isComposingRef)) {
      const selected = agentMentionAutocomplete.matches[selectedAgentMentionIndex];
      if (selected) {
        e.preventDefault();
        handleAgentMentionSelect(selected.id);
        return true;
      }
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setDismissedAgentAutocompleteValue(value);
      return true;
    }

    return false;
  }, [
    agentMentionAutocomplete,
    agentCommandOptions.length,
    closeDirectPicker,
    handleAgentCommandOptionSelect,
    handleAgentMentionSelect,
    isAgentCommandAutocompleteOpen,
    isAgentMentionAutocompleteOpen,
    isDirectPickerOpen,
    selectedAgentCommandIndex,
    selectedAgentMentionIndex,
    onComposerDraftDiscarded,
    setValue,
    value,
  ]);

  return {
    selectedAgentMentionIndex,
    selectedAgentCommandIndex,
    agentMentionAutocomplete,
    agentCommandOptions,
    agentCommandQuery,
    isAgentMentionAutocompleteOpen,
    isAgentCommandAutocompleteOpen,
    openAgentCommand,
    openAgentCommandFromSlash,
    handleAgentMentionSelect,
    handleAgentCommandOptionSelect,
    handleAutocompleteKeyDown,
  };
}
