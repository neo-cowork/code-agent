// 本轮已派出打包的 PPT 样张预览：成稿要等用户选完风格才做，样张由后台任务按宿主给的路径写。
// 模型派活前常已用 declare_deliverables 声明了最终 .pptx 和自拟的样张文件名，这些都不是本轮欠的文件。
// 本轮做没做成稿，宿主自己知道，不从回复的措辞里猜：缺的成稿不算本轮失败，回复点名了它就由宿主补一句实情。
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { Message } from '../../../shared/contract';
import { PPT_PREVIEW_ONLY_NOTE } from '../../../shared/i18n/pptPreviewTurn';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { createLogger } from '../../services/infra/logger';
import type { DeliverableDiskCheckResult } from './deliverableDiskCheck';
import { currentMessages } from './documentEvidenceBoundary';
import { analyzeRequestedOutputs } from './requestedOutputParser';

const logger = createLogger('PptPreviewTurn');

const DECK_PATTERN = /\.pptx$/i;
const IMAGE_PATTERN = /\.(?:png|jpe?g|webp)$/i;
const PACKAGED_SAMPLE_PATTERN = /(?:^|[\\/])theme-samples[\\/][^\\/]+$/;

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

/** Drops the missing files that are left to the preview from a disk check. What this turn wrote itself stays checked. */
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

/**
 * Inside the packaged step itself only the files the host listed are owed. The model may declare another one there,
 * such as the user's own name for the deck, but the packaged command never writes it.
 */
export function withoutFilesBesideHostList(check: DeliverableDiskCheckResult, contract: RequestedOutputs | undefined): DeliverableDiskCheckResult {
  if (!contract?.hostOwned) return check;
  const listed = new Set(contract.outputs.map(({ file }) => file?.normalize('NFC')));
  const missing = check.missing.filter((item) => item.kind !== 'not_on_disk' || listed.has(item.claim.resolved));
  if (missing.length === check.missing.length) return check;
  logger.info('close-out: files beside the host list are not owed by this packaged step', {
    event: 'deliverable_beside_host_list', files: check.missing.filter((item) => !missing.includes(item)).map((item) => item.claim.resolved),
  });
  return { ...check, missing };
}

/** File names in a reply: quoted ones may hold spaces, bare ones end at a space or punctuation. */
const NAMED_FILE = /[`"“「『<]([^`"”」』<>\n]{1,200}\.(?:pptx|png|jpe?g|webp))(?=[`"”」』>])|((?:[\w.~\\/-]|[\u4e00-\u9fff]){1,200}\.(?:pptx|png|jpe?g|webp))(?![A-Za-z0-9])/gi;
/** Chinese needs no space before a file name, so 已生成q3.pptx may mean q3.pptx. */
const readings = (name: string) => [name, name.replace(/^.*[\u4e00-\u9fff]/, '')];

/**
 * The reply of a preview turn names the later deck, or a sample, that is not there yet: the host adds what this turn
 * really did. Whether the reply said the file is done or comes later does not matter, the note is true after both.
 */
export function withPptPreviewNote(content: string, messages: readonly Message[], workingDirectory: string): string {
  const leftToPreview = filesLeftToPptPreview(messages);
  if (!leftToPreview) return content;
  const absent = [...content.matchAll(NAMED_FILE)].map((match) => match[1] ?? match[2])
    .filter((file) => readings(file).every((name) => leftToPreview(name) && !existsSync(resolve(workingDirectory, name))));
  if (absent.length === 0) return content;
  logger.info('close-out: reply names files left to the PPT preview, host note added', { event: 'ppt_preview_note', files: absent });
  return `${content.trimEnd()}\n\n${PPT_PREVIEW_ONLY_NOTE[getHostUiLocale()]}`;
}
