// ============================================================================
// 轮次导航条目（N-TURNRAIL）：每轮一项，预览取「用户那句 + 下一问前最后一条有正文的
// Neo 回复」——与 TurnCard 折叠视图同一口径（取法抽到这里，两处共用不复制）。
// 历史是整段加载的（restoreSession 走账本全量回放），所以没有「未加载」态；
// 跳转直接 scrollToIndex。
// ============================================================================
import type { RoleLabels } from '../stores/roleLabelsStore';
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { extractUserRequest } from '@shared/utils/turnScaffold';
import { stripLegacyTeamRecipeSeed } from '@shared/utils/legacyTeamRecipeDisplay';
import { formatEditRoleUserPrompt } from './formatEditRoleUserPrompt';

export interface TurnRailItem {
  turnId: string;
  turnNumber: number;
  /** 用户那句的一行预览（≤ 50 字，超出加「…」）；没有文字的轮为空串 */
  prompt: string;
  /** 首问答案的一行预览（≤ 120 字）；轮未结束或没有文字为空串 */
  response: string;
  /** Additional user messages within this run, in transcript order. */
  queuedMessages: { nodeId: string; prompt: string; response: string }[];
}

/** 爸 09-02 定：短会话不需要导航。1440×900 下一轮约 250–400px，8 轮 ≈ 3 屏，是需要位置感的起点。 */
export const TURN_RAIL_MIN_TURNS = 8;

const PROMPT_PREVIEW_MAX = 50;
const RESPONSE_PREVIEW_MAX = 120;

export function getTurnUserNode(turn: TraceTurn): TraceNode | null {
  return turn.nodes.find((node) => node.type === 'user') ?? null;
}

/**
 * 「结论」= 这一轮最后一条有正文的 assistant 文本。语音任务卡里要把派活指令节点
 * 自己排除掉——它也是 assistant_text 且有正文（改写后的指令）。
 */
export function getTurnFinalTextNode(turn: TraceTurn, isVoiceTurn: boolean): TraceNode | null {
  for (let index = turn.nodes.length - 1; index >= 0; index -= 1) {
    const node = turn.nodes[index];
    if (isAnswerText(node, isVoiceTurn)) {
      return node;
    }
  }
  return null;
}

function isAnswerText(node: TraceNode, voice: boolean): boolean {
  return node.type === 'assistant_text' && typeof node.content === 'string'
    && node.content.trim().length > 0 && !(voice && node.metadata?.voiceDispatch);
}

/** Each user starts a new answer range, even if the previous question went unanswered. */
export function getTurnSegments(turn: TraceTurn, voice: boolean) {
  const segments: { user: TraceNode; answer: TraceNode | null }[] = [];
  for (const node of turn.nodes) {
    if (node.type === 'user') {
      segments.push({ user: node, answer: null });
    } else if (segments.length && isAnswerText(node, voice)) {
      segments[segments.length - 1].answer = node;
    }
  }
  return segments;
}

/**
 * 记忆芯片只挂在这一轮的一个节点上。优先本轮结论（与折叠槽同一条），且它的
 * turnQuality 确有按条注入的记忆；否则取最后一条带记忆的 assistant_text
 * （正文还没落地时芯片先挂在那里，正文出现后挪到结论上）。没有则不渲染。
 * 模型迭代的 correlation.turnId 每段不同，不能当去重键。
 */
export function getTurnChipOwnerId(
  turn: TraceTurn,
  isVoiceTurn: boolean,
  nodeUsedMemory: (node: TraceNode) => boolean,
): string | null {
  const finalText = getTurnFinalTextNode(turn, isVoiceTurn);
  if (finalText && nodeUsedMemory(finalText)) return finalText.id;
  for (let index = turn.nodes.length - 1; index >= 0; index -= 1) {
    const node = turn.nodes[index];
    if (node.type === 'assistant_text' && nodeUsedMemory(node)) return node.id;
  }
  return null;
}

function previewText(content: string | undefined, max: number): string {
  const collapsed = (content ?? '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${Array.from(collapsed).slice(0, max).join('')}…`;
}

function isVoiceTurn(turn: TraceTurn): boolean {
  return turn.nodes.some((node) => Boolean(node.metadata?.voiceDispatch));
}

export function buildTurnRailItems(
  turns: readonly TraceTurn[],
  editRolePromptTemplate: string,
  roleLabels: RoleLabels | undefined,
  language: 'zh' | 'en',
): TurnRailItem[] {
  const projectPrompt = (raw: string | undefined) => (
    raw ? formatEditRoleUserPrompt(stripLegacyTeamRecipeSeed(extractUserRequest(raw)), editRolePromptTemplate, roleLabels, language) : raw
  );
  // 旧主理人 brief 行展示为空：该轮没有可预览的用户原话，从轨道里去掉（原文非空才算，空 prompt 的语音/附件轮照旧保留）
  const isLegacySeedTurn = (turn: TraceTurn) => {
    const raw = getTurnUserNode(turn)?.content;
    return Boolean(raw) && stripLegacyTeamRecipeSeed(extractUserRequest(raw as string)) === '';
  };
  return turns.filter((turn) => !turn.standalone && !isLegacySeedTurn(turn)).map((turn) => {
    const voice = isVoiceTurn(turn);
    const [first, ...queued] = getTurnSegments(turn, voice);
    const answer = first && !voice ? first.answer : getTurnFinalTextNode(turn, voice);
    return {
      turnId: turn.turnId,
      turnNumber: turn.turnNumber,
      prompt: previewText(projectPrompt(first?.user.content), PROMPT_PREVIEW_MAX),
      response: previewText(answer?.content, RESPONSE_PREVIEW_MAX),
      queuedMessages: queued.map(({ user, answer }) => ({
        nodeId: user.id,
        prompt: previewText(projectPrompt(user.content), PROMPT_PREVIEW_MAX),
        response: previewText(answer?.content, RESPONSE_PREVIEW_MAX),
      })),
    };
  });
}
