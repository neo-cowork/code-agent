// ============================================================================
// RoleChatProposal — a role suggests a dedicated new role while talking to the user
//
// Same block, store, dismissal window and confirmation as a wake suggestion. The
// block is for the host only, so it leaves the reply before the reply is streamed,
// saved or sent anywhere. The run stores it once it has finished.
// ============================================================================
import { nothingNewToAdd } from '../../../shared/i18n/roleChatProposal';
import { IPC_CHANNELS } from '../../../shared/ipc';
import type { RuntimeContext } from '../../agent/runtime/runtimeContext';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getPermissionModeManager } from '../../permissions/modes';
import { broadcastToRenderer } from '../../platform/windowBridge';
import { createLogger } from '../infra/logger';
import { listPersistentRoles } from './roleAssetService';
import { matchRoleAuthoringSeed } from './roleCreationIntent';
import { listRoleDrafts } from './roleDraftQueue';
import {
  newRoleExample, previewWakeProposals, PROPOSALS_FENCE, readChatAvoidTitles, storeWakeProposalsFromWake,
} from './roleWakeFindWork';

const logger = createLogger('RoleChatProposal');

/** An unfinished block runs to the end of the text. */
const BLOCK_IN_REPLY = /```wake_proposals\b[\s\S]*?(?:```|$)/i;
/** A /create-role interview goes on for a few messages before there is a draft. */
const ROLE_INTERVIEW_MESSAGES = 3;

export class RoleChatProposal {
  /** Streaming stops showing the reply from here on. */
  readonly openTag = PROPOSALS_FENCE;
  private block?: string;
  /** What the last reply says in place of its block. */
  private reason = '';
  private reasonGiven = false;

  constructor(private readonly roleId: string, readonly guidance: string) {}

  /**
   * Returns the reply without the block and keeps the block if it would add a card.
   * The case for the role is in the block too, and joins the reply only next to such a card.
   * One the user has already dealt with must not come back as text, so a reply that was
   * nothing else shows a neutral line instead.
   */
  async takeFrom(reply: string, callsTool = false): Promise<string> {
    const found = BLOCK_IN_REPLY.exec(reply);
    if (!found) return reply;
    const [card] = await this.input(found[0]).then(previewWakeProposals).catch((error: unknown) => {
      logger.warn('New-role suggestion could not be checked', { roleId: this.roleId, error: String(error) });
      return [];
    });
    if (card) this.block = found[0];
    const reason = card?.reason ?? '';
    // A run can write the block in more than one reply.
    this.reason = this.reasonGiven || reply.slice(0, found.index).includes(reason) ? '' : reason;
    if (reason) this.reasonGiven = true;
    const text = this.replaceBlock(reply);
    return text || callsTool ? text : card?.title ?? nothingNewToAdd[getHostUiLocale()];
  }

  /** Puts the reason from the last `takeFrom` where the block was. */
  replaceBlock(text: string): string {
    const found = BLOCK_IN_REPLY.exec(text);
    if (!found) return text;
    const before = text.slice(0, found.index);
    const after = [this.reason, text.slice(found.index + found[0].length).trim()].filter(Boolean).join('\n\n');
    if (!after || !before.trim()) return after || before.trimEnd();
    // `before` has been streamed. Only add to it, or the rest would not be streamed as well.
    return before.replace(/\n{0,2}$/, '\n\n') + after;
  }

  /** Stores the suggestion and tells open windows to show its card. */
  async store(): Promise<void> {
    if (!this.block) return;
    const stored = await storeWakeProposalsFromWake(await this.input(this.block));
    logger.info('New-role suggestion from chat', { roleId: this.roleId, stored });
    if (stored > 0) broadcastToRenderer(IPC_CHANNELS.ROLE_PROPOSALS_CHANGED, { roleId: this.roleId });
  }

  private async input(finalOutput: string): Promise<Parameters<typeof storeWakeProposalsFromWake>[0]> {
    const { resolveRoleProactivityConfig } = await import('./roleProactivity');
    return { roleId: this.roleId, finalOutput, config: await resolveRoleProactivityConfig(this.roleId), newRolesOnly: true };
  }
}

/** Undefined when nobody would see the card, or when this chat is already creating a role. */
export async function openRoleChatProposal(ctx: RuntimeContext, userText: string): Promise<RoleChatProposal | undefined> {
  const roleId = ctx.persistentRoleId;
  if (!roleId || !isUserConversation(ctx)) return;
  if (await isCreatingRole(ctx, userText)) return;
  const avoidTitles = await readChatAvoidTitles(roleId);
  if (!avoidTitles) return;
  const otherRoles = (await listPersistentRoles()).filter((id) => id !== roleId);
  return new RoleChatProposal(roleId, formatGuidance(avoidTitles, otherRoles));
}

async function isCreatingRole(ctx: RuntimeContext, userText: string): Promise<boolean> {
  const recent = ctx.messages.filter((message) => message.role === 'user' && message.visibility !== 'rewound')
    .slice(-ROLE_INTERVIEW_MESSAGES).map((message) => message.content);
  return [userText, ...recent].some((text) => matchRoleAuthoringSeed(text) !== null)
    || (await listRoleDrafts()).some((draft) => draft.sessionId === ctx.sessionId);
}

function isUserConversation(ctx: RuntimeContext): boolean {
  return ctx.historyVisibility !== 'meta'
    && ctx.publishContextHealth !== false
    && ctx.persistLongTermMemory !== false
    && ctx.budgetScope !== 'unattended'
    && !ctx.unattendedTurn && !ctx.auxiliaryRun && !ctx.delegationOrigin
    && !ctx.channelGuest && !ctx.neoTag && !ctx.goalMode
    && !getPermissionModeManager().isUnattendedSession(ctx.sessionId);
}

function formatGuidance(avoidTitles: readonly string[], otherRoles: readonly string[]): string {
  const english = getHostUiLocale() === 'en';
  const lines = english ? [
    'Suggesting a dedicated role: you may suggest one when all of these hold.',
    '- The same work has come up at least twice in this conversation, your history or your memory, or the user says it will keep coming up.',
    '- It is outside your own specialty.',
    '- It needs an owner from now on.',
    'First do what the user asked. Then put this block at the very end of that same reply, even if you also call a tool:',
    PROPOSALS_FENCE, `[${newRoleExample('en', true)}]`, '```',
    'The app turns the block into a card and the user decides. reason is one sentence on why a dedicated role would help. The app adds it to the end of your reply, so do not suggest a role or say the work needs one anywhere else in the reply. Do not mention the block, do not say a role was created, and do not create one yourself. The initial routine already covers when the work happens, so do not also draft or set up a scheduled task for it. Write title, reason, name, responsibilities and initialRoutine in the language the user writes in.',
    'Leave the block out for one-off requests and for work within your specialty.',
  ] : [
    '建议专人负责：以下几点都满足时，可以建议设立一名新角色。',
    '- 同一类工作在本次对话、履历或记忆里至少出现过两次，或用户说明以后还会反复需要。',
    '- 这类工作不属于你的专长。',
    '- 今后需要有人长期负责。',
    '先完成用户这次的要求，再在同一条回复的最末尾附上这一段，这条回复同时调用工具时也一样：',
    PROPOSALS_FENCE, `[${newRoleExample('zh', true)}]`, '```',
    '应用会把这一段变成一张卡片，由用户决定。reason 用一句话说明为什么值得交给专人，应用会把它接在回复末尾，回复的其他地方不要再建议设立角色或交给专人。不要提到这一段，不要说角色已经创建，也不要自己创建角色。初始例行工作已经包含时间安排，不要再为这类工作起草或设置定时任务。title、reason、name、responsibilities 和 initialRoutine 用用户所用的语言填写。',
    '一次性的要求和你专长内的工作都不要附这一段。',
  ];
  if (otherRoles.length > 0) {
    lines.push(`${english ? 'Other roles the user already has. Do not suggest a new one for work that is theirs: ' : '用户已有以下其他角色，属于他们的工作不要建议新角色：'}${JSON.stringify(otherRoles)}`);
  }
  if (avoidTitles.length > 0) {
    lines.push(`${english ? 'Already in front of the user, accepted or turned down. Do not suggest these again under any name, in the block or in the reply: ' : '以下建议用户已经看到或处理过，换个名字也不要再提，回复正文里也不要提：'}${JSON.stringify(avoidTitles)}`);
  }
  return ['<new_role_suggestion>', ...lines, '</new_role_suggestion>'].join('\n');
}
