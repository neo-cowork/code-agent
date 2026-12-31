import { createHash, randomUUID } from 'node:crypto';
import { FOREGROUND_NETWORK_REPLIES as replies } from '../../../shared/i18n/foregroundNetworkReplies';
import { detectMessageLanguage } from '../../../shared/sessionTitlePrompt';
import { BACKGROUND_STILL_RUNNING_SENTENCE, BACKGROUND_STILL_RUNNING_SENTENCE_EN } from '../../services/commandCenter/delegationGuidance';
import { foregroundPageRequest } from '../../tools/web/foregroundPage';
import type { ForegroundReadFailure } from '../../tools/web/readForegroundPage';
import { extractUserRequest } from '../turnScaffold';
import { canHandOffToBackground } from './toolRunPolicy';
import type { RuntimeContext } from './runtimeContext';
import type { ToolCall, ToolResult } from '../../../shared/contract';

// Approval, ordering, earlier context or a named helper: the model must read these.
const NEEDS_MODEL = /\b(?:before|after|confirm|approv\w*|permission|ask|unless|wait|instead|without|background|not|previous|earlier|above|same (?:format|way|style))\b|n't\b|先|确认|批准|同意|后台|别(?!的)|不[要用]|除非|等|刚才|上次|之前|以前|上面|按|根据|让|叫|交给|派|角色|专家/i;

// Knowing that the target is other pages does not tell us whom to assign.
// Auto-start only from direct read wording, not “请<角色>总结”, “Have <name>
// summarize”, or a URL followed by a separate request to someone else.
const DIRECT_LINKED_READ = /^(?:(?:please |kindly )?(?:summari[sz]e|read|translate|review|explain)\b|what (?:does|do) the (?:pages?|articles?)\b|(?:请(?:你)?\s*)?(?:总结|概括|归纳|阅读|读|看看|看一下|翻译)(?:一下|一遍)?\s*https?:\/\/)/i;
const URL_FIRST = /^https?:\/\/\S+[ \t]+([^\n]+)$/i;

function asksHostToReadLinkedPages(prompt: string): boolean {
  if (NEEDS_MODEL.test(prompt)) return false;
  const following = URL_FIRST.exec(prompt)?.[1];
  const urlFirstRead = following && !/[请托]/.test(following);
  return Boolean(DIRECT_LINKED_READ.test(prompt) || urlFirstRead) && foregroundPageRequest(prompt)?.kind === 'other-pages';
}

/**
 * Work the foreground cannot do and that needs no judgement, so the host starts
 * the background task itself instead of relying on the model to call the tool:
 * - a direct, self-contained English verification question without a link;
 * - a self-contained request to read the pages one public link leads to.
 * Qualifications, approval instructions and mixed requests keep normal routing.
 */
export function networkHandoff(ctx: RuntimeContext): ToolCall | undefined {
  if (!ctx.foregroundToolFace || ctx.delegationOrigin || ctx.goalMode || ctx.control.forceFinalResponseReason
    || !ctx.allowedToolNames?.includes('delegate_task')) return;
  const prompt = extractUserRequest(ctx.turn.runUserPrompt).trim();
  const linkedPages = !hasAttachment(ctx) && asksHostToReadLinkedPages(prompt);
  if (!linkedPages && (!/^(?:please )?(?:verify|check) online (?:whether|if) [\w -]{3,140}[?.]?$/i.test(prompt)
    || /\b(?:before|after|confirm|approval|permission|ask|then|and|without|instead|unless|only|wait|background|first)\b/i.test(prompt))) return;
  if (!canHandOffToBackground(ctx)) return;
  return {
    id: randomUUID(), name: 'delegate_task',
    arguments: {
      title: prompt,
      short_name: linkedPages ? replies[detectMessageLanguage(prompt) ?? 'en'].pages.name
        : prompt.replace(/^please /i, '').split(' ').slice(0, 2).join(' '),
      lane_key: createHash('sha256').update(prompt).digest('hex').slice(0, 24),
      submission_key: ctx.turn.currentTurnId, prompt,
    },
  };
}

function hasAttachment(ctx: RuntimeContext): boolean {
  return Boolean([...ctx.messages].reverse().find(message => message.role === 'user')?.attachments?.length);
}

export function networkReply(ctx: RuntimeContext, calls: ToolCall[], results: ToolResult[], handoff?: ToolCall): string | undefined {
  if (!ctx.foregroundToolFace || ctx.delegationOrigin || ctx.control.isCancelled || ctx.turn.needsReinference) return;
  if (calls.length !== 1 || results.length !== 1 || calls[0].id !== results[0].toolCallId) return;
  const [call] = calls;
  const [result] = results;
  const request = extractUserRequest(ctx.turn.runUserPrompt);
  const language = detectMessageLanguage(request) ?? 'en';
  if (call.id === handoff?.id) {
    const words = foregroundPageRequest(request)?.kind === 'other-pages' ? replies[language].pages : replies.en;
    if (!result.success) return words.failed;
    const receipt = result.metadata?.sessionTask as { outcome?: string; tasks?: { taskId?: string; status?: string }[] } | undefined;
    if (receipt?.outcome === 'declined') return words.declined;
    const task = receipt?.tasks?.[0];
    if (task?.taskId) {
      if (receipt?.outcome === 'accepted') return words.started;
      if (receipt?.outcome === 'queued') return words.queued;
      if (receipt?.outcome === 'reused') {
        if (task.status === 'running') return language === 'zh' ? BACKGROUND_STILL_RUNNING_SENTENCE : BACKGROUND_STILL_RUNNING_SENTENCE_EN;
        if (task.status === 'queued') return words.alreadyQueued;
      }
    }
    // Let normal receipt handling explain unanswered cards and terminal task details.
    return undefined;
  }
  if (call.name !== 'web_fetch' || result.success) return;
  if (result.metadata?.foregroundSignInRequired === true) return replies[language].login;
  // A model can misplace the brackets of the choice, which leaves nothing to click.
  const failure = result.metadata?.foregroundReadFailure as ForegroundReadFailure | undefined;
  if (!failure) return;
  const { offer, ...reasons } = replies[language].unread;
  return canHandOffToBackground(ctx) ? `${reasons[failure]}\n\n${offer}` : reasons[failure];
}
