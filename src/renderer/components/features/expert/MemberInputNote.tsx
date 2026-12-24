// 主对话里的折叠记录：用户绕过团长直接给某位成员补了一句 / 让他改道（N-SUBAGENT-INPUT）。
// 一行灰字，不占气泡；团长收工汇总时看得见用户说了什么。
import React from 'react';
import type { TraceNode } from '@shared/contract/trace';
import { useI18n } from '../../../hooks/useI18n';
import { unnamedMemberLabel } from '../../../utils/agentRoleLabel';
import { localizeStoredMemberName } from '@shared/localizeBuiltinRole';

export const MemberInputNote: React.FC<{ node: TraceNode }> = ({ node }) => {
  const { t, language } = useI18n();
  const record = node.metadata?.memberInput;
  if (!record) return null;
  // Stored memberName stays raw; localize only for display.
  const shownName = unnamedMemberLabel(record.memberId, record.memberName, t.agentRoleLabels)
    ?? localizeStoredMemberName(record.memberName, language);
  const label = (record.mode === 'redirect' ? t.expert.memberBar.mainRecordRedirect : t.expert.memberBar.mainRecordSupplement)
    .replace('{name}', shownName);
  return (
    <p data-testid="member-input-note" className="truncate text-xs text-zinc-500" title={node.content}>
      {label}{node.content}
    </p>
  );
};
