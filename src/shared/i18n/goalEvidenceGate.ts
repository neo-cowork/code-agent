// ============================================================================
// Goal Evidence Gate（闸0）用户侧/事件侧中文理由（大白话、无内部工具名/字段名/整句英文）
// ============================================================================

export const GOAL_EVIDENCE_VISIBLE_REPLY_REASON = '已收到对话中的回复，接下来核对回复内容。';

export const GOAL_EVIDENCE_DEFERRED_REASON = '未附带自报依据，交由后续自动检查核对。';

export const GOAL_EVIDENCE_MISSING_ACTION_PROBLEM = '这次会话里找不到对应的成功记录，请核对所列的命令、浏览器操作或会话检索。';

export const GOAL_EVIDENCE_NOTHING_CLAIMED_PROBLEM =
  '这次提交完成时没有附带任何可核对的完成依据（既没有列出生成的文件，也没有列出实际做过的操作步骤）。';

export const GOAL_EVIDENCE_INSUFFICIENT_FALLBACK_REASON = '完成依据不足，暂时无法确认完成。';

export function formatMissingFileProblem(input: {
  isClaimedDeliverable: boolean;
  filePath: string;
  absolutePath: string;
}): string {
  const prefix = input.isClaimedDeliverable ? '有一个自报的文件读不到' : '事先声明的产物读不到';
  return `${prefix}：${input.filePath}（核验路径：${input.absolutePath}）。`;
}

export function formatVerifiedEvidenceReason(evidenceCount: number, strayFiles: string[]): string {
  const base = `已完成核对（共 ${evidenceCount} 项依据）`;
  if (strayFiles.length === 0) return `${base}。`;
  return `${base}；另有 ${strayFiles.length} 个约定范围外的额外文件（${strayFiles.slice(0, 3).join('、')}）。`;
}

export function formatExhaustedEvidenceReason(maxBounces: number, problemCount: number): string {
  return `完成依据已连续核对 ${maxBounces} 次仍未齐备（还有 ${problemCount} 项待核实），先进入后续检查。`;
}
