// ============================================================================
// RoleWakeProposalsCard — 每日醒来「外部增量」巡检给出的一键工作提议，以及对话中建议的新角色
// 与首次醒来卡同位挂在专家主会话顶部（RoleFirstWakeThreadBanner）。点击 = 以提议
// prompt 在该专家会话开一轮对话（发送/写日历仍走审批）；「先不」= 搁置期内不再出现。
// ============================================================================
import React, { useState } from 'react';
import type { RoleWakeProposal } from '@shared/contract/roleAssets';
import { useI18n } from '../../../hooks/useI18n';
import { toast } from '../../../hooks/useToast';
import { DomainInvokeError } from '../../../services/ipcService';
import { acceptWakeProposal, dismissWakeProposal, listWakeProposals } from '../../../services/rolesClient';
import { Button } from '../../primitives/Button';
import { prepareCreateRoleChat } from '../../../utils/startCreateRoleChat';
import { useWakeProposals } from './useWakeProposals';
import { prepareExpertThread } from '../../../utils/inviteExpert';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('RoleWakeProposalsCard');

interface RoleWakeProposalsCardProps {
  roleId: string;
  /** 包一层会话顶部的栏宽（与 RoleFirstWakeCard.framed 同款）。 */
  framed?: boolean;
}

export const RoleWakeProposalsCard: React.FC<RoleWakeProposalsCardProps & {
  /** Other chats with this role show its new-role suggestions but leave daily work to its main thread. */
  newRolesOnly?: boolean;
}> = ({ roleId, framed, newRolesOnly }) => {
  const { proposals, remove } = useWakeProposals(roleId);
  const shown = newRolesOnly ? proposals.filter((proposal) => proposal.kind === 'create_role') : proposals;
  return <RoleWakeProposalList roleId={roleId} framed={framed} proposals={shown} remove={remove} />;
};

export const RoleWakeProposalList: React.FC<RoleWakeProposalsCardProps & {
  proposals: RoleWakeProposal[];
  remove: (title: string) => void;
}> = ({ roleId, framed, proposals, remove }) => {
  const { t } = useI18n();
  const copy = t.roleWakeProposals;
  const [busy, setBusy] = useState(false);
  if (!proposals.length) return null;

  // Accepting removes the stored proposal for good, so a role draft is only taken
  // once there is a session to put it in. Until then the card stays available.
  const acceptRoleDraft = async (title: string): Promise<void> => {
    if (!(await listWakeProposals(roleId)).some((pending) => pending.title === title)) {
      remove(title);
      return;
    }
    const chat = await prepareCreateRoleChat();
    if (!chat) return;
    let prompt: string | undefined;
    try {
      prompt = (await acceptWakeProposal(roleId, title))?.prompt;
    } finally {
      if (!prompt) await chat.discard();
    }
    remove(title);
    if (prompt) chat.open(prompt);
  };

  const handleAccept = async (proposal: RoleWakeProposal): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      if (proposal.kind === 'create_role') {
        await acceptRoleDraft(proposal.title);
        return;
      }
      const open = await prepareExpertThread(roleId);
      if (!open) return;
      const accepted = await acceptWakeProposal(roleId, proposal.title);
      remove(proposal.title);
      // null：已不在 pending（别处点过），同步本地状态即可
      if (accepted) await open({ seed: accepted.prompt });
    } catch (error) {
      // 宿主对已不在 pending 返回 NOT_FOUND。invokeDomain 抛 DomainInvokeError，不是 null。
      // 这是预期缺席：卡片消失，不开新一轮。其它错误继续抛出。
      if (error instanceof DomainInvokeError && error.code === 'NOT_FOUND') {
        remove(proposal.title);
        return;
      }
      if (proposal.kind !== 'create_role') throw error;
      logger.warn('Could not open the role draft', { roleId, error });
      toast.error(copy.openFailed);
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = async (proposal: RoleWakeProposal): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await dismissWakeProposal(roleId, proposal.title);
      remove(proposal.title);
    } finally {
      setBusy(false);
    }
  };

  // 与 RoleFirstWakeCard 同一视觉语言（role-wake-prototype.html 屏一）：无填充面板、
  // 安静的描边按钮 + 淡的「先不」，颜色全走主题 token。mb-2 mt-2 同款间距语义。
  const body = (
    <div
      className="mb-2 mt-2"
      data-testid="role-wake-proposals-card"
    >
      <p className="text-sm text-text-tertiary">{copy.heading}</p>
      <div className="mt-2 space-y-1.5">
        {proposals.map((proposal) => (
          <div key={proposal.title} className="flex flex-wrap items-center gap-2">
            {proposal.kind === 'create_role' && (
              <div className="w-full space-y-1 break-words text-sm text-text-secondary">
                <p className="font-medium text-text-primary">{copy.createRole} · {proposal.draft.name}</p>
                <p>{proposal.title}</p>
                <p>{copy.responsibilities} {proposal.draft.responsibilities}</p>
                <p>{copy.initialRoutine} {proposal.draft.initialRoutine}</p>
              </div>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => { void handleAccept(proposal); }}
            >
              {proposal.kind === 'create_role' ? copy.accept : proposal.title}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => { void handleDismiss(proposal); }}
            >
              {copy.dismiss}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
  if (!framed) return body;
  return (
    <div className="chat-col-pad mt-2">
      <div className="mx-auto w-full max-w-3xl">{body}</div>
    </div>
  );
};
