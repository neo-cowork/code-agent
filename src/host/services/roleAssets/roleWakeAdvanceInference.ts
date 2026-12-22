import { SWARM_GOAL } from '../../../shared/constants';

/** advance 多步推进时模型给出的 goal 提案（内部文档 §3.2） */
export interface AdvanceGoalProposal {
  goal: string;
  /** 可选的闸1 验证命令；缺省时把 goal 文本作为闸2 软评审条件 */
  verify?: string;
}

/** 从 advance 醒来产出解析 goal 提案。 有 <goal> 标记 → 返回提案（含可选 <verify>）；无 → 返回 null（按普通 advance 处理，不发起 goal run）。 */
export function parseAdvanceGoalProposal(finalOutput: string): AdvanceGoalProposal | null {
  const goalMatch = finalOutput.match(SWARM_GOAL.GOAL_TAG_PATTERN);
  const goal = goalMatch?.[1]?.trim();
  if (!goal) return null;
  const verifyMatch = finalOutput.match(SWARM_GOAL.VERIFY_TAG_PATTERN);
  const verify = verifyMatch?.[1]?.trim();
  return verify ? { goal, verify } : { goal };
}
