// ============================================================================
// CronEventScheduleFields —— 'event' 调度（通道消息/群监听）的触发源选择。
// 账号 + 可选会话/群都来自 useChannelCatalog（与结果推送同一份目录）；选了具体
// 群 = 群监听绑定（未 @ 也触发），留空 = 该账号任意会话。
// connector:mail 源的草稿不走本组件：mail 源有自己的编辑 UI（CronMailEventFields，
// N-TRIGGER-MAIL-CREATE-ENTRY-K1 起），draft 级 scheduleType 分型为 'event-mail'。
// 单次预算上限是 event 任务的必填项，直接摆在触发源旁边（不藏进「高级选项」），
// 与高级选项里的同一个 draft 字段双向同步。护栏提示按 shared 校验器的 reason
// 映射出的本地化文案渲染（校验判据与 createJob 同一份；是否显示由外层闸门控制，
// 选完调度类型不立刻报）。
// ============================================================================

import { FlatFeeBudgetNote } from './FlatFeeBudgetNote';
import React, { useEffect, useRef, useState } from 'react';
import type { ChannelConversation } from '@shared/contract/channel';
import { Button } from '../../primitives/Button';
import { Input } from '../../primitives/Input';
import { Select } from '../../primitives/Select';
import { FormField } from '../../composites/FormField';
import { useI18n } from '../../../hooks/useI18n';
import { useAppStore } from '../../../stores/appStore';
import { useChannelCatalog } from './useChannelCatalog';

type CatalogGroup = ChannelConversation & { accountId: string };

function resolvePreferredGroup(name: string, groups: CatalogGroup[]): CatalogGroup | 'ambiguous' | undefined {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s/gu, '');
  const wanted = normalize(name);
  if (!wanted) return undefined;
  const normalizedGroups = groups.map((group) => ({ group, name: normalize(group.name) }));
  const exact = normalizedGroups.filter((candidate) => candidate.name === wanted);
  const matches = exact.length === 0 && Array.from(wanted).length >= 2
    ? normalizedGroups.filter((candidate) => candidate.name.includes(wanted))
    : exact;
  return matches.length > 1 ? 'ambiguous' : matches[0]?.group;
}

interface CronEventScheduleFieldsProps {
  /** 绑定的通道账号 id；空 = 尚未选择（未通过护栏）。 */
  accountId: string;
  /** 限定的会话/群 id；空 = 该账号任意会话。 */
  chatId: string;
  /** 选定账号；第二参带回通道目录里的账号显示名（确认卡行摘要用，编辑器等调用方可忽略）。 */
  onAccountChange: (accountId: string, accountName?: string) => void;
  /** 选定会话/群（空 = 任意会话）；第二参带回目录里的群显示名（同上，可忽略）。 */
  onChatChange: (chatId: string, chatName?: string) => void;
  /** 单次预算上限（USD，draft 字符串）；event 任务必填 > 0。 */
  maxRunBudget: string;
  onBudgetChange: (value: string) => void;
  /** 按校验器 reason 映射出的本地化违规文案；null = 合规或未到显示时机。 */
  validationMessage: string | null;
  /**
   * 按群名预选（/schedule event 草案的用户原话群名）：目录加载完且用户还没手选群时，
   * 优先选唯一的同名群，其次选唯一包含该简称的群。编辑器不传 = 行为不变。
   */
  preferredChatName?: string;
  /**
   * 确认卡专用（opt-in）：账号为空时自动预选（只有一个账号 / 多账号里仅一个目录含 preferredChatName），
   * 并在群为空时给出琥珀色提示。每个挂载实例只判定一次——调用方按草案 id 给本组件 key，换草案即重置。
   * 编辑器不传 = 行为不变。
   */
  autoPreselect?: boolean;
  /** 模板要求选择一个群，或通过独立按钮确认监听所有会话。 */
  requireChat?: boolean;
  /** 显式选择任意会话时通知调用方。 */
  onAnyChatChosen?: () => void;
}

export const CronEventScheduleFields: React.FC<CronEventScheduleFieldsProps> = ({
  accountId,
  chatId,
  onAccountChange,
  onChatChange,
  maxRunBudget,
  onBudgetChange,
  validationMessage,
  preferredChatName,
  autoPreselect,
  requireChat,
  onAnyChatChosen,
}) => {
  const { t } = useI18n();
  const cc = t.cronCenter;
  const openSettingsTab = useAppStore((state) => state.openSettingsTab);
  const { accounts, accountsLoading, conversationsByAccount } = useChannelCatalog();
  const selectedAccount = accounts.find((account) => account.id === accountId);
  const staleAccount = Boolean(accountId && !accountsLoading && !selectedAccount);
  const conversationState = selectedAccount ? conversationsByAccount[selectedAccount.id] : undefined;
  const wantedName = preferredChatName?.trim();
  const searchAccounts = autoPreselect ? accounts : accounts.filter((account) => account.id === accountId);
  const catalogsReady = !accountsLoading && searchAccounts.every((account) => (
    conversationsByAccount[account.id]?.loading === false
  ));
  const resolution = wantedName && catalogsReady
    ? resolvePreferredGroup(wantedName, searchAccounts.flatMap((account) => (
      conversationsByAccount[account.id].conversations.map((group) => ({ ...group, accountId: account.id }))
    )))
    : undefined;
  const matchedAccountId = resolution && resolution !== 'ambiguous' ? resolution.accountId : undefined;
  const groupInAccount = matchedAccountId === accountId && resolution !== 'ambiguous' ? resolution : undefined;
  const matchedGroupId = groupInAccount?.id;
  const matchedGroupName = groupInAccount?.name;

  // 按群名预选：回调走 ref，避免调用方内联箭头让本效应随每次渲染重跑。
  const onChatChangeRef = useRef(onChatChange);
  onChatChangeRef.current = onChatChange;
  // 预选每个群名只尝试一次（rework r1 Important 2）：目录就绪后为本 preferredChatName
  // 做过一次判定（选中同名群或确认没有）就记下——用户随后把群改回「任意会话」、或
  // 换账号清空选择时，不能因为 chatId 又空了就把显式选择弹回同名群。
  const preselectedChatNamesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!preferredChatName || chatId || !selectedAccount || !catalogsReady) return;
    if (preselectedChatNamesRef.current.has(preferredChatName)) return;
    preselectedChatNamesRef.current.add(preferredChatName);
    if (matchedGroupId) onChatChangeRef.current(matchedGroupId, matchedGroupName);
  }, [preferredChatName, chatId, selectedAccount, catalogsReady, matchedGroupId, matchedGroupName]);

  // 账号自动预选：只判定一次（做过判定就记下，用户之后清空/改选不会被弹回）。
  const onAccountChangeRef = useRef(onAccountChange);
  onAccountChangeRef.current = onAccountChange;
  const accountPreselectDoneRef = useRef(false);
  useEffect(() => {
    if (!autoPreselect || accountId || accountPreselectDoneRef.current) return;
    if (accountsLoading || accounts.length === 0) return;
    if (accounts.length === 1) {
      accountPreselectDoneRef.current = true;
      onAccountChangeRef.current(accounts[0].id, accounts[0].name);
      return;
    }
    if (wantedName && !catalogsReady) return;
    accountPreselectDoneRef.current = true;
    const matchedAccount = accounts.find((account) => account.id === matchedAccountId);
    if (matchedAccount) onAccountChangeRef.current(matchedAccount.id, matchedAccount.name);
  }, [autoPreselect, accountId, accounts, accountsLoading, wantedName, catalogsReady, matchedAccountId]);

  const handleAccountChange = (value: string) => {
    if (value === '__unavailable__') return;
    accountPreselectDoneRef.current = true;
    onAccountChange(value, accounts.find((account) => account.id === value)?.name);
    // 会话/群隶属于账号：换账号时旧绑定不再有意义，清掉旧会话。
    onChatChange('');
  };

  const accountOptions = [
    ...(staleAccount ? [{ value: '__unavailable__', label: accountId }] : []),
    { value: '', label: cc.eventAccountPlaceholder, disabled: true },
    ...accounts.map((account) => ({
      value: account.id,
      // 账号名是用户自己起的，不拼内部通道类型串（同 CronResultChannel 的口径）。
      label: account.name,
    })),
  ];

  const chatListed = conversationState?.conversations.some((conversation) => conversation.id === chatId) ?? false;
  const nameFoundInAccount = Boolean(groupInAccount);
  const chatScope = requireChat ? chatId.trim() : chatId;
  const chatNotice = requireChat && selectedAccount && !chatScope
    ? 'required'
    : autoPreselect && !chatId
    ? (resolution === 'ambiguous' ? 'ambiguous' : wantedName && !nameFoundInAccount ? 'not-found' : 'any-notice')
    : null;
  // 点名了群却没选群时确认卡会拦确认；放行入口必须是独立按钮——原生 select 重选已选中的
  // 「任意会话」不触发 change，账号没有任何群 / 只能手填时更没有别的项可切。
  const [anyChosen, setAnyChosen] = useState(false);
  useEffect(() => {
    setAnyChosen(false);
  }, [accountId, chatScope]);
  const chooseAnyChat = () => {
    setAnyChosen(true);
    onChatChange('');
    onAnyChatChosen?.();
  };
  const showChatNotice = chatNotice !== 'required' || !anyChosen;
  const chatNoticeBlock = chatNotice && (
    <div
      className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-badge-warning"
      data-testid={showChatNotice ? `cron-event-chat-${chatNotice}` : undefined}
    >
      {showChatNotice && <p>
        {chatNotice === 'required' ? cc.eventChatRequired
          : chatNotice === 'ambiguous' ? cc.editorChrome.eventChatAmbiguous
          : chatNotice === 'not-found'
          ? cc.eventChatNotFoundNotice.replace('{name}', wantedName ?? '')
          : cc.eventChatAnyNotice}
      </p>}
      {(requireChat || wantedName) && selectedAccount && (
        anyChosen ? (
          <p className="mt-1.5" data-testid="cron-event-chat-any-chosen">{cc.eventChatAnyChosen}</p>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="mt-1.5"
            data-testid="cron-event-chat-choose-any"
            onClick={chooseAnyChat}
          >
            {cc.eventChatChooseAny}
          </Button>
        )
      )}
    </div>
  );
  const chatOptions = [
    requireChat && !anyChosen
      ? { value: '', label: cc.eventChatRequiredLabel, disabled: true }
      : { value: '', label: cc.eventChatAny },
    ...(!chatListed && chatId ? [{ value: chatId, label: chatId }] : []),
    ...(conversationState?.conversations.map((conversation) => ({
      value: conversation.id,
      label: conversation.name,
    })) ?? []),
  ];

  return (
    <div className="space-y-3" data-testid="cron-event-schedule-fields">
      <FormField label={cc.eventAccountLabel} required htmlFor="cron-event-account">
        <Select
          id="cron-event-account"
          value={staleAccount ? '__unavailable__' : accountId}
          options={accountOptions}
          onChange={(event) => handleAccountChange(event.target.value)}
          disabled={accountsLoading}
        />
      </FormField>

      {accountsLoading && <p className="text-xs text-zinc-500">{cc.resultPushLoading}</p>}

      {!accountsLoading && accounts.length === 0 && !staleAccount && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
          <span>{cc.eventNoAccounts}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => openSettingsTab('channels')}>
            {cc.resultPushConnect}
          </Button>
        </div>
      )}

      {staleAccount && (
        <div
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-badge-warning"
          data-testid="cron-event-account-unavailable"
        >
          {cc.eventAccountUnavailable.replace('{value}', accountId)}
        </div>
      )}

      {selectedAccount && conversationState?.loading && (
        <p className="text-xs text-zinc-500">{cc.resultPushLoading}</p>
      )}

      {!selectedAccount && chatNotice === 'ambiguous' && chatNoticeBlock}

      {selectedAccount && conversationState && !conversationState.loading && conversationState.supported && !conversationState.error && (
        <div>
          <FormField label={requireChat ? cc.eventChatRequiredLabel : cc.eventChatLabel} htmlFor="cron-event-chat">
            <Select
              id="cron-event-chat"
              value={chatId}
              options={chatOptions}
              onChange={(event) => {
                onChatChange(
                  event.target.value,
                  conversationState.conversations.find((conversation) => conversation.id === event.target.value)?.name,
                );
                if (!requireChat && !event.target.value) onAnyChatChosen?.();
              }}
            />
          </FormField>
          {!requireChat && <p className="mt-1 text-xs text-zinc-500">{cc.eventChatHint}</p>}
          {chatNoticeBlock}
        </div>
      )}

      {selectedAccount && conversationState && !conversationState.loading && (!conversationState.supported || conversationState.error) && (
        <div>
          <FormField label={requireChat ? cc.eventChatRequiredManualLabel : cc.eventChatManualLabel} htmlFor="cron-event-chat-manual">
            <Input
              id="cron-event-chat-manual"
              value={chatId}
              placeholder={requireChat ? undefined : cc.eventChatManualPlaceholder}
              onChange={(event) => {
                onChatChange(event.target.value);
                if (!requireChat && !event.target.value) onAnyChatChosen?.();
              }}
            />
          </FormField>
          {(conversationState.error || !requireChat) && (
            <p className="mt-1 text-xs text-zinc-500">
              {conversationState.error ? cc.resultPushListFailed : cc.eventChatManualHint}
            </p>
          )}
          {chatNoticeBlock}
        </div>
      )}

      <FormField
        label={cc.eventBudgetLabel}
        required
        htmlFor="cron-event-budget"
        hint={cc.eventBudgetHint}
      >
        <Input
          id="cron-event-budget"
          type="number"
          value={maxRunBudget}
          onChange={(event) => onBudgetChange(event.target.value)}
          placeholder="0.5"
        />
      </FormField>

      <FlatFeeBudgetNote variant="cron" />
      <p className="text-xs text-zinc-500" data-testid="cron-event-constraints-hint">
        {cc.eventConstraintsHint}
      </p>

      {validationMessage && (
        <div
          className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-badge-danger"
          data-testid="cron-event-validation"
        >
          {validationMessage}
        </div>
      )}
    </div>
  );
};
