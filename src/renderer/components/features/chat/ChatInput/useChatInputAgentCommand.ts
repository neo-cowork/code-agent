import { useCallback, useEffect, useMemo, useState } from 'react';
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
 * 纯结构性抽取自 index.tsx，零行为改动。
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
  // 底栏专家 chip 直接打开 picker 时不把 `/agent ` 写进草稿；用打开那一刻的文本
  // 绑定这次直接打开，输入框一变（用户继续打字）就自动关闭。
  const [directAgentPickerValue, setDirectAgentPickerValue] = useState<string | null>(null);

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
  const isDirectAgentPickerOpen = directAgentPickerValue !== null && directAgentPickerValue === value;
  const agentCommandOptions = useMemo(
    () => isDirectAgentPickerOpen
      ? getAgentCommandOptions(agentEntries, '')
      : agentSlashCommandQuery === null
        ? []
        : getAgentCommandOptions(agentEntries, agentSlashCommandQuery),
    [agentEntries, agentSlashCommandQuery, isDirectAgentPickerOpen],
  );
  const isAgentCommandAutocompleteOpen = (
    agentSlashCommandQuery !== null || isDirectAgentPickerOpen
  ) && agentCommandOptions.length > 0;

  useEffect(() => {
    if (directAgentPickerValue !== null && directAgentPickerValue !== value) {
      setDirectAgentPickerValue(null);
    }
  }, [directAgentPickerValue, value]);

  useEffect(() => {
    if (!isDirectAgentPickerOpen) return;
    const closeWhenOutside = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        setDirectAgentPickerValue(null);
        return;
      }
      if (
        target.closest('[data-agent-command-autocomplete]')
        || target.closest('[data-testid="chat-input-agent-chip-group"]')
      ) {
        return;
      }
      setDirectAgentPickerValue(null);
    };
    document.addEventListener('mousedown', closeWhenOutside);
    return () => document.removeEventListener('mousedown', closeWhenOutside);
  }, [isDirectAgentPickerOpen]);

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
      setActiveAgentId(row.expertId);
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
    // 从 slash 面板接力 `/`/`/a`/`/agent` 这类裸触发词时仍按原链路补全成 `/agent `；
    // 其余入口（底栏专家 chip，包括空输入框与已有草稿）直接开同一个专家面板，
    // 不碰输入框文本，也就不会把 `/agent ` 写进 composer draft。
    if (/^\s*\/(?:a(?:g(?:e(?:n(?:t)?)?)?)?)?\s*$/i.test(value)) {
      setDirectAgentPickerValue(null);
      setDismissedAgentAutocompleteValue(null);
      setValue('/agent ');
    } else {
      setDirectAgentPickerValue(value);
    }
    focusComposer();
  }, [focusComposer, setSlashFilter, setShowSlashPopover, setValue, value]);

  const handleAgentCommandOptionSelect = useCallback((index: number) => {
    const option = agentCommandOptions[index];
    if (!option) return;
    // 与 slash 总面板 AGENTS 组一致：chip 立即生效，触发文本（含已输入 query）整体清掉，
    // 不再把 `/agent <token>` 留在输入框当路由前缀（发送时 activeAgentId 优先，见 buildEnvelope）。
    // 面板已无 Default 项（2026-07-29 起）；恢复默认路由 = 删掉底栏专家 chip。
    if (!option.id) return;
    setActiveAgentId(option.id);
    setPendingAgentSelection({
      id: option.id,
      name: agentEntries.find((entry) => entry.id === option.id)?.displayName || option.name || option.id,
      token: option.token,
      via: 'agent_command',
    });
    const wasDirectPickerOpen = isDirectAgentPickerOpen;
    if (wasDirectPickerOpen) setDirectAgentPickerValue(null);
    setValue((prev) => {
      const withoutLeadingAgentCommand = removeLeadingAgentCommandTrigger(prev);
      if (withoutLeadingAgentCommand !== prev) return withoutLeadingAgentCommand;
      return wasDirectPickerOpen ? removeTrailingSlashToken(prev) : prev;
    });
    setSelectedAgentCommandIndex(index);
    requestAnimationFrame(() => inputAreaRef.current?.focus());
  }, [agentCommandOptions, agentEntries, inputAreaRef, isDirectAgentPickerOpen, setActiveAgentId, setPendingAgentSelection, setValue]);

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
        if (isDirectAgentPickerOpen) {
          setDirectAgentPickerValue(null);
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
    agentSlashCommandQuery,
    handleAgentCommandOptionSelect,
    handleAgentMentionSelect,
    isAgentCommandAutocompleteOpen,
    isAgentMentionAutocompleteOpen,
    isDirectAgentPickerOpen,
    selectedAgentCommandIndex,
    selectedAgentMentionIndex,
    setValue,
    value,
  ]);

  return {
    selectedAgentMentionIndex,
    selectedAgentCommandIndex,
    agentMentionAutocomplete,
    agentCommandOptions,
    isAgentMentionAutocompleteOpen,
    isAgentCommandAutocompleteOpen,
    openAgentCommand,
    handleAgentMentionSelect,
    handleAgentCommandOptionSelect,
    handleAutocompleteKeyDown,
  };
}
