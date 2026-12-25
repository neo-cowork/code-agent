// 本轮已派出打包的 PPT 样张预览：成稿要等用户选完风格才做，样张由后台任务按宿主给的路径写。
// 模型派活前常已用 declare_deliverables 声明了最终 .pptx 和自拟的样张文件名，这些都不是本轮欠的文件。
import { basename } from 'node:path';
import type { Message } from '../../../shared/contract';
import { createLogger } from '../../services/infra/logger';
import type { DeliverableDiskCheckResult } from './deliverableDiskCheck';
import { currentMessages } from './documentEvidenceBoundary';

const logger = createLogger('PptPreviewTurn');

const DECK_PATTERN = /\.pptx$/i;
const IMAGE_PATTERN = /\.(?:png|jpe?g|webp)$/i;
const PACKAGED_SAMPLE_PATTERN = /(?:^|[\\/])theme-samples[\\/][^\\/]+$/;

/**
 * Tells which files a turn does not owe because it dispatched the packaged preview: the later deck, and sample
 * images the packaged step owns or the replaced plan named. Undefined when this turn dispatched no such preview.
 * The marker is on the delegate_task receipt, or on the bounced call when the host handed the turn off itself.
 */
export function filesLeftToPptPreview(messages: readonly Message[]): ((file: string) => boolean) | undefined {
  const active = currentMessages(messages);
  const dispatched = new Set(active.flatMap((message) => (message.toolResults ?? [])
    .filter((result) => result.metadata?.pptSampleStage === 'preview')
    .map((result) => result.toolCallId)));
  if (dispatched.size === 0) return undefined;
  const replacedPlans = active.flatMap((message) => message.toolCalls ?? [])
    .filter((call) => dispatched.has(call.id))
    .map((call) => JSON.stringify(call.arguments ?? {}).normalize('NFC'));
  return (file) => DECK_PATTERN.test(file) || (IMAGE_PATTERN.test(file)
    && (PACKAGED_SAMPLE_PATTERN.test(file) || replacedPlans.some((plan) => plan.includes(basename(file).normalize('NFC')))));
}

/** Drops the missing files that are left to the preview from a disk check. A file this turn wrote itself stays checked. */
export function withoutPptPreviewFiles(check: DeliverableDiskCheckResult, messages: readonly Message[]): DeliverableDiskCheckResult {
  const leftToPreview = filesLeftToPptPreview(messages);
  if (!leftToPreview) return check;
  const missing = check.missing.filter((item) => item.claim.source === 'written' || !(item.kind === 'none_produced'
    ? item.requestedFormat === 'pptx' || item.requestedFormat === 'image'
    : leftToPreview(item.claim.resolved)));
  if (missing.length === check.missing.length) return check;
  logger.info('close-out: packaged PPT preview dispatched, later files not owed by this turn', {
    event: 'deliverable_left_to_ppt_preview',
    files: check.missing.filter((item) => !missing.includes(item)).map((item) => item.requestedFormat ?? item.claim.resolved),
  });
  return { ...check, missing };
}
