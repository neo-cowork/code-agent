// ============================================================================
// ProjectComposer —— 协作空间底部输入框。
// 直接复用主聊天 ChatInput 完整件（爸 2026-07-30 拍板「把外面的完整输入框搬进来或用同一个」）。
// sessionless 模式 = 主界面新会话草稿同款语义：会话绑定的部件（/loop、记忆开关、资料库 pin、
// 实时通话）按既有草稿态逻辑降级提示，不会绑到项目页背后那个会话上发错配置。
// 发送链路：onSend(envelope) 内 createSession（显式 projectId 钉住归属；workingDirectory
// 仍传项目目录，目录可空）→ 乐观上屏首条用户消息
// （落地即进行中态：切进会话那一刻消息已在时间线上，不再先 stare 几秒空态）
// → pendingProjectChatSeed（完整 envelope，clientMessageId 与乐观消息同 id）
// → switchSession，ChatView 消费 seed 把 envelope 真正发给 agent（sendMessage 按 id 去重
// 不双份）；发送失败 ChatView 侧回滚乐观消息。@neo 前缀原样透传，不特殊处理。
// ============================================================================

import React, { useCallback, useEffect, useState } from 'react';
import type { Message } from '@shared/contract';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import type { Project } from '@shared/contract/project';
import { SKILL_CHANNELS } from '@shared/ipc/channels';
import { generateMessageId } from '@shared/utils/id';
import { truncateAtWordBoundary } from '@shared/utils/truncateAtWordBoundary';
import { useProjectComposerReturn } from '../../../hooks/usePageReturn';
import { useI18n } from '../../../hooks/useI18n';
import { toast } from '../../../hooks/useToast';
import { useComposerStore, spaceScopeKey } from '../../../stores/composerStore';
import { useProjectChatSeedStore } from '../../../stores/projectChatSeedStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useSkillStore } from '../../../stores/skillStore';
import { invokeSkillIPCOrThrow } from '../../../services/invokeSkillIPC';
import { readSessionRuntimeModelState } from '../../../utils/ensureModelConfigured';
import { createLogger } from '../../../utils/logger';
import { markLastSendOfflineFailure } from '../../../utils/offlineSend';
import { getServerReconnectingMessage } from '../../../utils/serverConnectionMonitor';
import { ChatInput } from '../chat/ChatInput';
import { deriveSkillLibraryId } from '../chat/ChatInput/slashPickerModel';

export interface ProjectComposerProps {
  project: Project | null;
}

const TITLE_MAX_LENGTH = 30;
const TITLE_ELLIPSIS = '…';

function formatSessionTitle(source: string): string {
  if (source.length <= TITLE_MAX_LENGTH) return source;

  const budget = TITLE_MAX_LENGTH - TITLE_ELLIPSIS.length;
  // A UTF-16 cut can land between the two units of a supplementary character.
  const splitsSurrogatePair = (source.codePointAt(budget - 1) ?? 0) > 0xffff;
  const prefix = source.slice(0, splitsSurrogatePair ? budget - 1 : budget);
  return truncateAtWordBoundary(source, Array.from(prefix).length) ?? `${prefix}${TITLE_ELLIPSIS}`;
}

const logger = createLogger('ProjectComposer');

/**
 * 发送时补挂载：sessionless 期选中的未挂载 skill（deferMountUntilSend）只记了当轮选择，
 * createSession 拿到新会话 id 后在这里落进会话。host 侧 mount 幂等（已挂载直接 true），
 * 所以选中已挂载 skill 或复用空白草稿会话都安全。失败不拦发送——已打的字不能丢，
 * 报 toast + warn 留痕。
 */
async function mountSelectedSkillsForSession(
  sessionId: string,
  skillIds: string[],
  mountFailedPrefix: string,
): Promise<void> {
  const availableSkills = useSkillStore.getState().availableSkills;
  const byName = new Map(availableSkills.map((skill) => [skill.name, skill]));
  for (const skillId of skillIds) {
    const skill = byName.get(skillId);
    const libraryId = skill ? deriveSkillLibraryId(skill) : 'unknown';
    try {
      const mounted = await invokeSkillIPCOrThrow(
        SKILL_CHANNELS.SESSION_MOUNT,
        sessionId,
        skillId,
        libraryId,
      );
      if (mounted !== true) throw new Error('skill:session:mount returned no confirmation');
    } catch (error) {
      logger.warn('Failed to mount deferred skill for new session', { sessionId, skillId, error });
      toast.error(mountFailedPrefix + skillId);
    }
  }
}

export const ProjectComposer: React.FC<ProjectComposerProps> = ({ project }) => {
  useProjectComposerReturn(project?.id);
  const [sending, setSending] = useState(false);
  const { t } = useI18n();

  // 进入空间页 = 激活 space 槽：会话里配置的 skill/pin/专家不得漏进来；
  // 离开时 activateScope 会把空间配置快照回去，回会话可还原。
  useEffect(() => {
    useComposerStore.getState().activateScope(spaceScopeKey(project?.id), {
      workingDirectory: project?.workspacePath ?? null,
    });
  }, [project?.id, project?.workspacePath]);

  const handleSend = useCallback(async (envelope: ConversationEnvelope): Promise<boolean> => {
    const content = envelope.content.trim();
    if (!content && !(envelope.attachments?.length)) return false;
    if (sending) return false;
    setSending(true);
    try {
      const titleSource = content || envelope.attachments?.[0]?.name || '';
      const title = formatSessionTitle(titleSource);
      // createSession 内 handoffActiveScopeToSession：space 槽 → 新会话槽 + pin 物化 + 专家 bind
      const session = await useSessionStore.getState().createSession(title || undefined, {
        workingDirectory: project?.workspacePath ?? undefined,
        projectId: project?.id,
        // 失败时留在空间页，已输入的文字才能留在这个输入框里。
        preserveSecondaryPages: true,
      });
      if (!session) {
        if (
          useSessionStore.getState().error === getServerReconnectingMessage()
          || await readSessionRuntimeModelState(null, { allowCloudManaged: false }) === 'offline'
        ) {
          markLastSendOfflineFailure(envelope.clientMessageId);
        }
        return false;
      }
      // sessionless 期选中的 skill 在这里补挂载（新会话 id 已知、切页之前）；
      // 失败不拦发送，已打的字不能丢（toast + warn 留痕）
      const selectedSkillIds = envelope.context?.selectedSkillIds ?? [];
      if (selectedSkillIds.length > 0) {
        await mountSelectedSkillsForSession(
          session.id,
          selectedSkillIds,
          t.slashSelect.mountSkillFailedPrefix,
        );
      }
      // 乐观上屏：createSession 已把 currentSessionId 切到新会话，消息直接进它的时间线。
      const userMessage: Message = {
        id: envelope.clientMessageId ?? generateMessageId(),
        role: 'user',
        content: envelope.content,
        timestamp: Date.now(),
        ...(envelope.attachments?.length ? { attachments: envelope.attachments } : {}),
      };
      useSessionStore.getState().addMessage(userMessage);
      useProjectChatSeedStore.getState().setPendingProjectChatSeed({
        sessionId: session.id,
        envelope: { ...envelope, clientMessageId: userMessage.id },
      });
      // switchSession 会 closeSecondaryPages()，本页让位给新会话；ChatView 消费 seed 发出首条消息
      await useSessionStore.getState().switchSession(session.id);
      return true;
    } finally {
      setSending(false);
    }
  }, [project?.id, project?.workspacePath, sending, t.slashSelect.mountSkillFailedPrefix]);

  return (
    <div className="shrink-0 border-t border-zinc-800/70" data-testid="project-space-composer">
      <ChatInput
        onSend={handleSend}
        disabled={sending}
        sessionless
        scopeProjectId={project?.id ?? null}
      />
    </div>
  );
};
