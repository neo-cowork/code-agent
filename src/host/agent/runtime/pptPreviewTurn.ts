// 本轮已派出打包的 PPT 样张预览：成稿要等用户选完风格才做，样张由后台任务按宿主给的路径写。
// 模型派活前常已用 declare_deliverables 声明了最终 .pptx 和自拟的样张文件名，这些都不是本轮欠的文件。
import { basename } from 'node:path';
import type { Message } from '../../../shared/contract';
import { createLogger } from '../../services/infra/logger';
import type { DeliverableDiskCheckResult } from './deliverableDiskCheck';
import { currentMessages } from './documentEvidenceBoundary';
import { analyzeRequestedOutputs } from './requestedOutputParser';

const logger = createLogger('PptPreviewTurn');

const DECK_PATTERN = /\.pptx$/i;
const IMAGE_PATTERN = /\.(?:png|jpe?g|webp)$/i;
const PACKAGED_SAMPLE_PATTERN = /(?:^|[\\/])theme-samples[\\/][^\\/]+$/;

/** Wording that puts a file later, or is about the samples, the task or the outline rather than a finished file. */
const NOT_A_FINISHED_FILE = /会|将|待|等|后|先|选|再|样|预览|任务|大纲|草稿|内容|计划|准备|未|没|不|尚|\b(?:will|would|going to|to be|once|after|when|until|before|later|not|never|yet|samples?|previews?|tasks?|background|outline|draft|content|plan|pick|choose|chosen|choice)\b|['’]ll|n['’]t|\.json\b|\bfor\s+\S*\.pptx/i;
/** A lead-in such as "Once you pick a style," belongs to the clause after its comma. */
const LATER_LEAD_IN = /((?:\b(?:once|after|when|if|as soon as)\b|等|待|选)[^,，.。!！?？;；\n]*)[,，]/gi;

/** One sentence per line, with a lead-in kept next to what it governs, so each clause can be judged by itself. */
export const clausesOnOwnLines = (text: string): string => text.replace(LATER_LEAD_IN, '$1 ').replace(/\.\s+/g, '.\n');

/** A quoted deck name is a name, whatever words it contains. */
const QUOTED_DECK = /[`"'「『][^`"'」』\n]*\.pptx[`"'」』]/gi;

/** The clause already has a delivery verb. True when it says a file is finished, which the preview does not excuse. */
export const saysFileIsFinished = (clause: string): boolean => !NOT_A_FINISHED_FILE.test(clause.replace(QUOTED_DECK, 'deck.pptx'));

const fileKey = (file: string) => basename(file).normalize('NFC').toLowerCase();
const deckKeys = (files: readonly unknown[]) => new Set(files
  .filter((file): file is string => typeof file === 'string' && DECK_PATTERN.test(file.trim())).map((file) => fileKey(file.trim())));

/**
 * One preview stands for one later deck. When the user named or the model declared more decks than that, a deck the
 * replaced plan does not mention is a separate one if the user named it, or if the plan does mention another.
 */
function separateDecks(active: readonly Message[], previews: number, plans: readonly string[]): (file: string) => boolean {
  const named = deckKeys(active.filter((message) => message.role === 'user' && !message.isMeta)
    .flatMap((message) => analyzeRequestedOutputs(message.content).targetFiles));
  const declared = deckKeys(active.flatMap((message) => message.toolCalls ?? [])
    .filter((call) => call.name === 'declare_deliverables')
    .flatMap((call) => (Array.isArray(call.arguments.final_artifacts) ? call.arguments.final_artifacts as unknown[] : [])));
  if (Math.max(named.size, declared.size) <= previews) return () => false;
  const planned = (key: string) => plans.some((plan) => plan.toLowerCase().includes(key));
  const planNamesOne = [...named, ...declared].some(planned);
  return (file) => !planned(fileKey(file)) && (named.has(fileKey(file)) || (named.size === 0 && planNamesOne));
}

/**
 * Tells which files a turn does not owe because it dispatched the packaged preview: the later deck, and sample
 * images the packaged step owns or the replaced plan named. Undefined when this turn dispatched no such preview.
 * The marker is on the delegate_task receipt, or on the bounced call when the host handed the turn off itself.
 */
export function filesLeftToPptPreview(messages: readonly Message[]): ((file: string) => boolean) | undefined {
  const active = currentMessages(messages);
  const marked = active.flatMap((message) => message.toolResults ?? [])
    .filter((result) => result.metadata?.pptSampleStage === 'preview');
  if (marked.length === 0) return undefined;
  const dispatched = new Set(marked.map((result) => result.toolCallId));
  // Only delegate_task receipts name their task, and a reused preview names the same one again. A handoff marks every
  // call of its batch and carries the whole request, so next to a delegated preview it is about the same deck.
  const previews = new Set(marked.flatMap((result) => result.metadata?.pptSampleTaskId ?? [])).size || 1;
  const replacedPlans = active.flatMap((message) => message.toolCalls ?? [])
    .filter((call) => dispatched.has(call.id))
    .map((call) => JSON.stringify(call.arguments ?? {}).normalize('NFC'));
  const separate = separateDecks(active, previews, replacedPlans);
  return (file) => (DECK_PATTERN.test(file) && !separate(file)) || (IMAGE_PATTERN.test(file)
    && (PACKAGED_SAMPLE_PATTERN.test(file) || replacedPlans.some((plan) => plan.includes(basename(file).normalize('NFC')))));
}

/**
 * Drops the missing files that are left to the preview from a disk check. The claims of the check were already held
 * against the preview when they were collected, so what this turn wrote or called finished stays checked.
 */
export function withoutPptPreviewFiles(check: DeliverableDiskCheckResult, messages: readonly Message[]): DeliverableDiskCheckResult {
  const leftToPreview = filesLeftToPptPreview(messages);
  if (!leftToPreview) return check;
  const missing = check.missing.filter((item) => check.claims.includes(item.claim) || !(item.kind === 'none_produced'
    ? item.requestedFormat === 'pptx' || item.requestedFormat === 'image'
    : leftToPreview(item.claim.resolved)));
  if (missing.length === check.missing.length) return check;
  logger.info('close-out: packaged PPT preview dispatched, later files not owed by this turn', {
    event: 'deliverable_left_to_ppt_preview',
    files: check.missing.filter((item) => !missing.includes(item)).map((item) => item.requestedFormat ?? item.claim.resolved),
  });
  return { ...check, missing };
}
