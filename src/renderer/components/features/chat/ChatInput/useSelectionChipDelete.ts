// ============================================================================
// useSelectionChipDelete - 框选删除 / 剪切连同内联 chip 一起删，紧接着 ⌘Z 一步撤销（FB-3308）
// ============================================================================
//
// 产品负责人 11-30 拍板（选项 A）：⌘A（或任何覆盖到 chip 的选区）后 Backspace / Delete / 剪切，
// chip 跟文字一起删——逐类走 chip × 的同一条移除路径（附件 / skill / 资料库 pin / 会话与产物引用），
// 发送键随之回到不可用，下一条草稿不再带旧附件或 skill。紧接着的原生 ⌘Z 把这一步快照写回 store：
// 浏览器把挂载点还原回原位时 chip 就落在原位，否则由编辑器对账补到末尾。
// 快照只留一步：下一次非撤销编辑、发送、切换会话 / 作用域都会丢掉它；不经编辑区 input 的草稿变更
// （「+」上传、拖放、× 移除、+ 菜单挂技能、编辑区外改写文字）同样作废它，⌘Z 只撤浏览器那一步。
// ⌘A 后粘贴 / 打字等插入类编辑不经这里，chip 照旧保留（#3819 / #3830）；命令 chip 仍按 DOM 在场裁剪。

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { MessageAttachment } from '../../../../../shared/contract';
import type { ConversationArtifactReference, ConversationSessionReference } from '@shared/contract/conversationEnvelope';
import { useComposerStore } from '../../../../stores/composerStore';
import { getSessionPin, setSessionPin } from '../../../../services/libraryClient';
import { enqueueSessionPinTask, showLibraryPinError } from '../../../../services/sessionPinQueue';
import { notifyLibraryPinChanged } from '../../knowledge/libraryPinEvents';
import { useI18n } from '../../../../hooks/useI18n';
import type { InlineChipView } from './InlineComposerChip';
import type { InlineChipsEdit } from './InputArea';

interface DeletedChipsSnapshot {
  attachments: MessageAttachment[];
  skillIds: string[];
  libraryItemIds: string[];
  sessionReferences: ConversationSessionReference[];
  artifactReferences: ConversationArtifactReference[];
  /** 删除前各列表的先后（id），写回时按它排回原位（信封里的顺序与删除前一致） */
  order: { attachments: string[]; skills: string[]; sessions: string[]; artifacts: string[] };
  /** 删除后草稿里应剩的 chip（删除前全集减去被删），用来认出删除之后的别的草稿变更 */
  remainingKeys: string[];
  /** 被删的 chip 里还没在草稿里消失过的（资料库 pin 等异步移除的过渡态）；消失过的再出现就是新的草稿变更 */
  pendingRemovalKeys: Set<string>;
}

interface SelectionChipDeleteParams {
  sessionId: string | null;
  scopeProjectId: string | null;
  inlineChips: InlineChipView[];
  attachments: MessageAttachment[];
  sessionReferences: ConversationSessionReference[];
  artifactReferences: ConversationArtifactReference[];
  /** chip × 的逐类移除（ChatInput.handleRemoveInlineChip），资料库 pin 经 removeLibraryPin */
  removeInlineChip: (chip: InlineChipView) => void;
  setAttachments: Dispatch<SetStateAction<MessageAttachment[]>>;
  setSessionReferences: Dispatch<SetStateAction<ConversationSessionReference[]>>;
  setArtifactReferences: Dispatch<SetStateAction<ConversationArtifactReference[]>>;
}

type LibraryPinCopy = Parameters<typeof showLibraryPinError>[1];

/**
 * 草稿里的 chip 是否仍是删除留下的样子：多出别的 chip、少了没被删的 chip、或被删的 chip 消失后又回来
 * （「+」菜单挂回同一个 skill 等），都说明删除之后有过不经编辑区 input 的草稿变更。被删的 chip 在第一次
 * 消失之前还在不算变更——资料库 pin 等异步移除的过渡态；核到它已消失就从过渡态里划掉。
 */
function chipsUnchangedSinceDeletion(chips: InlineChipView[], snapshot: DeletedChipsSnapshot): boolean {
  const keys = new Set(chips.map((chip) => chip.key));
  for (const key of snapshot.pendingRemovalKeys) {
    if (!keys.has(key)) snapshot.pendingRemovalKeys.delete(key);
  }
  const allowed = new Set([...snapshot.remainingKeys, ...snapshot.pendingRemovalKeys]);
  return snapshot.remainingKeys.every((key) => keys.has(key)) && [...keys].every((key) => allowed.has(key));
}

/**
 * 写回删除前的列表（按删除前先后，未删的取当前对象、被删的取快照对象）。只在当前列表正好是
 * 「删除前减去被删」时写回；对不上（还没渲染的别的变更）就原样保留——不挤掉、不截断任何条目。
 */
function restoreList<T>(current: T[], deleted: T[], idOf: (item: T) => string, order: string[]): T[] {
  const deletedIds = new Set(deleted.map(idOf));
  const expected = order.filter((id) => !deletedIds.has(id));
  if (current.length !== expected.length || current.some((item, index) => idOf(item) !== expected[index])) return current;
  const byId = new Map([...deleted, ...current].map((item) => [idOf(item), item] as const));
  return order.flatMap((id) => {
    const item = byId.get(id);
    return item === undefined ? [] : [item];
  });
}

// 与 @ 面板资料库行的钉住路径同口径（useAtMentionPanel 的 ensurePinned）：无会话写 composer 槽的
// pin 意图；有会话排进同一条 pin 写入队列（排在 chip 删除那次写入之后），以 host 现状为准补写缺的条目，
// 再广播 libraryPinEvents 让内联 chip 重新拉取。
function repinLibraryItems(sessionId: string | null, itemIds: string[], copy: LibraryPinCopy): void {
  if (!sessionId) {
    const store = useComposerStore.getState();
    store.setPendingPinItemIds([...store.pendingPinItemIds, ...itemIds]);
    return;
  }
  enqueueSessionPinTask(sessionId, async () => {
    const fresh = await getSessionPin(sessionId);
    const missing = itemIds.filter((id) => !fresh.itemIds.includes(id));
    if (missing.length > 0) await setSessionPin(sessionId, [...fresh.itemIds, ...missing]);
  })
    .then(() => notifyLibraryPinChanged(sessionId))
    .catch((error: unknown) => {
      notifyLibraryPinChanged(sessionId);
      showLibraryPinError(error, copy, () => useComposerStore.getState().requestFilePicker());
    });
}

export function useSelectionChipDelete(params: SelectionChipDeleteParams): {
  handleInlineChipsEdited: (edit: InlineChipsEdit) => void;
  forgetDeletedChips: () => void;
} {
  const libraryCopy = useI18n().t.library;
  const latestRef = useRef(params);
  latestRef.current = params;
  const snapshotRef = useRef<DeletedChipsSnapshot | null>(null);

  const forgetDeletedChips = useCallback(() => {
    snapshotRef.current = null;
  }, []);

  // 切换会话 / 作用域：上一份草稿的撤销快照不能落进新草稿
  useEffect(() => {
    snapshotRef.current = null;
  }, [params.sessionId, params.scopeProjectId]);

  // 删除之后草稿里的 chip 又有别的增减（「+」上传、拖放、× 移除、+ 菜单挂技能…都不经编辑区 input）：快照作废
  useEffect(() => {
    const snapshot = snapshotRef.current;
    if (snapshot && !chipsUnchangedSinceDeletion(params.inlineChips, snapshot)) snapshotRef.current = null;
  }, [params.inlineChips]);

  const restoreDeletedChips = useCallback(() => {
    const snapshot = snapshotRef.current;
    snapshotRef.current = null;
    // 变更已渲染、上面的 effect 还没来得及跑时，以最近一次渲染为准同样作废
    if (!snapshot || !chipsUnchangedSinceDeletion(latestRef.current.inlineChips, snapshot)) return;
    const { sessionId, setAttachments, setSessionReferences, setArtifactReferences } = latestRef.current;
    const { order } = snapshot;
    const byId = (item: { id: string }) => item.id;
    if (snapshot.attachments.length > 0) {
      setAttachments((prev) => restoreList(prev, snapshot.attachments, byId, order.attachments));
    }
    if (snapshot.skillIds.length > 0) {
      const store = useComposerStore.getState();
      const skillIds = restoreList(store.selectedSkillIds, snapshot.skillIds, (id) => id, order.skills);
      if (skillIds !== store.selectedSkillIds) store.setSelectedSkillIds(skillIds);
    }
    if (snapshot.sessionReferences.length > 0) {
      setSessionReferences((prev) => restoreList(prev, snapshot.sessionReferences, byId, order.sessions));
    }
    if (snapshot.artifactReferences.length > 0) {
      setArtifactReferences((prev) => restoreList(prev, snapshot.artifactReferences, byId, order.artifacts));
    }
    if (snapshot.libraryItemIds.length > 0) {
      repinLibraryItems(sessionId, snapshot.libraryItemIds, libraryCopy);
    }
  }, [libraryCopy]);

  const handleInlineChipsEdited = useCallback(({ deletedBySelection, historyUndo }: InlineChipsEdit) => {
    if (historyUndo) {
      restoreDeletedChips();
      return;
    }
    snapshotRef.current = null;
    if (deletedBySelection.length === 0) return;
    const { inlineChips, attachments, sessionReferences, artifactReferences, removeInlineChip } = latestRef.current;
    const deleted = new Set(deletedBySelection);
    const chips = inlineChips.filter((chip) => deleted.has(chip.key) && chip.kind !== 'command');
    if (chips.length === 0) return;
    const idsOf = (kind: InlineChipView['kind']) => chips.filter((chip) => chip.kind === kind).map((chip) => chip.id);
    const fileIds = new Set(idsOf('file'));
    const sessionIds = new Set(idsOf('session'));
    const artifactIds = new Set(idsOf('artifact'));
    snapshotRef.current = {
      attachments: attachments.filter((attachment) => fileIds.has(attachment.id)),
      skillIds: idsOf('skill'),
      libraryItemIds: idsOf('library'),
      sessionReferences: sessionReferences.filter((reference) => sessionIds.has(reference.id)),
      artifactReferences: artifactReferences.filter((reference) => artifactIds.has(reference.id)),
      order: {
        attachments: attachments.map((attachment) => attachment.id),
        skills: [...useComposerStore.getState().selectedSkillIds],
        sessions: sessionReferences.map((reference) => reference.id),
        artifacts: artifactReferences.map((reference) => reference.id),
      },
      remainingKeys: inlineChips.filter((chip) => !deleted.has(chip.key)).map((chip) => chip.key),
      pendingRemovalKeys: new Set(deletedBySelection),
    };
    chips.forEach(removeInlineChip);
  }, [restoreDeletedChips]);

  return { handleInlineChipsEdited, forgetDeletedChips };
}
