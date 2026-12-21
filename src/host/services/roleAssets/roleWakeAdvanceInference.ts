import { ROLE_PROACTIVITY, SWARM_GOAL } from '../../../shared/constants';
import { stripWakeMarkup } from './wakeRationale';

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

const ADVANCE_SIGNAL_PATTERN = /(?:TODO|待办|未完成|下一步(?:需要|要)|还没做|尚未|待处理|待推进|未验证|verify|test\s+-f)/i;
const VERIFY_COMMAND_PATTERN = /(?:^|[\s，。；;])((?:test\s+-f\s+(?:"[^"]+"|'[^']+'|[^\s，。；;]+))|(?:npx\s+vitest\s+run[^\n，。；;]*)|(?:npm\s+(?:run\s+)?test[^\n，。；;]*)|(?:pnpm\s+test[^\n，。；;]*)|(?:yarn\s+test[^\n，。；;]*))/im;

function cleanInferredText(text: string): string {
  return text
    .replace(/^[\s\-*[\]\d.)]+/, '')
    .replace(/^下一步(?:需要|要)[:：]?\s*/, '')
    .replace(/^目标是[:：]?\s*/, '')
    .replace(/[。；;，,]+$/g, '')
    .trim();
}

function inferVerifyCommand(text: string): string | undefined {
  const command = text.match(VERIFY_COMMAND_PATTERN)?.[1]?.trim();
  return command ? cleanInferredText(command) : undefined;
}

function inferGoalText(text: string, verify?: string): string {
  const explicitGoal = text.match(/(?:目标是|下一步(?:需要|要))[:：]?\s*([^\n。]+)/)?.[1];
  if (explicitGoal) return cleanInferredText(explicitGoal);

  const todoLine = text
    .split('\n')
    .map((line) => cleanInferredText(line))
    .find((line) => ADVANCE_SIGNAL_PATTERN.test(line) && line.length > 0 && !line.includes(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX));
  if (todoLine) return todoLine.slice(0, 160);

  const changedFile = text.match(/(?:创建|生成|写入|修改)\s+([A-Za-z0-9_.-]+\.(?:md|txt|json|tsx?|jsx?|html|css|xlsx?|pptx?))/)?.[1];
  if (changedFile && verify) return `完成 ${changedFile} 并通过 ${verify} 验证`;
  if (verify) return `完成履历中的未完成待办，并通过 ${verify} 验证`;
  return '推进履历中的未完成待办';
}

/** 模型偶尔会把明确的可验证下一步误标为 report。这里只在产出/角色资产里出现 强推进信号时做确定性兜底，避免把普通巡检简报伪装成 advance。 */
export function inferAdvanceGoalProposalFromWake(finalOutput: string, contextBlock?: string | null): AdvanceGoalProposal | null {
  const explicitProposal = parseAdvanceGoalProposal(finalOutput);
  if (explicitProposal) return explicitProposal;
  const source = [stripWakeMarkup(finalOutput), contextBlock ?? ''].filter((s) => s.trim().length > 0).join('\n');
  if (!ADVANCE_SIGNAL_PATTERN.test(source)) return null;
  const verify = inferVerifyCommand(source);
  const goal = inferGoalText(source, verify);
  return verify ? { goal, verify } : { goal };
}
