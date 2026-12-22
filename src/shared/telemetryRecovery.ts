// 「由运行记录还原的用户消息」的共享口径：宿主写入标记、模型上下文补回免责声明、
// 界面剥掉历史行里已拼进正文的旧前缀，三处共用同一段文本。
import type { Message } from './contract';
import { extractUserRequest, TURN_SCAFFOLD_BLOCK_TAGS } from './utils/turnScaffold';

const REGISTERED_SCAFFOLD_BLOCK_PATTERNS = TURN_SCAFFOLD_BLOCK_TAGS.map((openTag) => {
  const tagName = openTag.slice(1, -1);
  return {
    prefix: `<${tagName}`,
    regex: new RegExp(`\\s*<${tagName}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tagName}>\\s*`, 'g'),
  };
});

const USER_REQUEST_ENVELOPE_RE = /(?:^|\n)<user_request>[\s\S]*<\/user_request>/;

function stripRemainingTurnScaffoldBlocks(content: string): string {
  let next = content;
  for (const { prefix, regex } of REGISTERED_SCAFFOLD_BLOCK_PATTERNS) {
    if (!next.includes(prefix)) continue;
    next = next.replace(regex, '\n\n');
  }
  return next.replace(/\n{3,}/g, '\n\n').trim();
}

function extractRequestWithAppendedText(content: string): string {
  const envelope = USER_REQUEST_ENVELOPE_RE.exec(content);
  if (!envelope) return content;
  const prefix = content.slice(0, envelope.index);
  const suffix = content.slice(envelope.index + envelope[0].length);
  return [
    stripRemainingTurnScaffoldBlocks(prefix),
    extractUserRequest(envelope[0]),
    stripRemainingTurnScaffoldBlocks(suffix),
  ].filter(Boolean).join('\n\n');
}

// 这两段中文是历史数据和模型上下文的固定前缀，不随界面语言切换。
/** 旧版提示全文：只用于识别/剥掉已落库的历史行，不再发给模型。 */
const LEGACY_TELEMETRY_RECOVERY_NOTICE = {
  zh: '【历史恢复提示】原始 user 消息缺失；以下内容由脱敏后的 telemetry 重建，不是用户原话。路径、标识符、数字和敏感值可能已被缩写或替换，不要将它们当作可直接执行的精确文件或命令目标。',
};

/** 只给模型看的提示：用大白话交代还原来源，并规定对用户怎么说、不许全机搜索。 */
const TELEMETRY_RECOVERY_NOTICE = {
  zh: '【历史恢复提示】这条用户消息是根据 App 的运行记录还原的，措辞、路径和数字可能被缩短或写错，不要把缩短的路径当作确切目标。用户问起这条消息时，只对用户说「这条消息是根据运行记录还原的，路径可能不完整」，并请用户给出完整路径，或把文件直接发给你。不要为了找这个缩短的路径去搜索整台电脑或用户的个人文件夹。回复里不要出现 telemetry、重建、脱敏、home、shell、Glob 这些词，也不要提任何工具名。',
};

const NOTICE_PREFIX = `${TELEMETRY_RECOVERY_NOTICE.zh}\n\n`;
const LEGACY_NOTICE_PREFIX = `${LEGACY_TELEMETRY_RECOVERY_NOTICE.zh}\n\n`;

/** 旧版本已把免责声明拼进正文落库的历史行。 */
function hasLegacyTelemetryRecoveryPrefix(content: string): boolean {
  return content.startsWith(LEGACY_NOTICE_PREFIX) || content.startsWith(NOTICE_PREFIX);
}

/** 展示用：去掉旧前缀，其余原样返回。 */
export function stripTelemetryRecoveryNotice(content: string): string {
  if (content.startsWith(LEGACY_NOTICE_PREFIX)) return content.slice(LEGACY_NOTICE_PREFIX.length);
  if (content.startsWith(NOTICE_PREFIX)) return content.slice(NOTICE_PREFIX.length);
  return content;
}

/** 记忆摘要里被截断过的旧提示残留：完整前缀已剥不掉，只能按开头识别并丢弃。 */
export function isTelemetryRecoveryNoticeResidue(text: string): boolean {
  return /^【历史恢复提示】/.test(text.trim());
}

/**
 * 派生类出口（标题 / 规则摘要 / 技能复盘草稿 / 蒸馏信号 / 目标检查点）共用的用户文本入口：
 * 先剥外层旧恢复前缀，再拆掉模型面 turn 脚手架（包装及原话范围之外的系统规则块），
 * 最后兜底剥内层旧恢复前缀；只剩恢复提示截断残留的消息整条丢弃（空串 = 该消息视为没有正文）。
 */
export function stripTelemetryRecoveryNoticeOrResidue(content: string): string {
  const withoutOuterNotice = stripTelemetryRecoveryNotice(content);
  if (isTelemetryRecoveryNoticeResidue(withoutOuterNotice)) return '';
  if (!USER_REQUEST_ENVELOPE_RE.test(withoutOuterNotice)) return withoutOuterNotice;
  const extracted = withoutOuterNotice.trimEnd().endsWith('</user_request>')
    ? extractUserRequest(withoutOuterNotice)
    : extractRequestWithAppendedText(withoutOuterNotice);
  const stripped = stripTelemetryRecoveryNotice(extracted);
  return isTelemetryRecoveryNoticeResidue(stripped) ? '' : stripped;
}

/** 新标记或旧前缀任一成立即视为「由运行记录还原」。 */
export function isTelemetryRecoveredMessage(
  message: Pick<Message, 'role' | 'content' | 'metadata'>,
): boolean {
  if (message.role !== 'user') return false;
  return message.metadata?.telemetryRecovered === true
    || (typeof message.content === 'string' && hasLegacyTelemetryRecoveryPrefix(message.content));
}

function withTelemetryRecoveryNotice(content: string): string {
  if (content.startsWith(NOTICE_PREFIX)) return content;
  // 旧前缀行：换成新提示，模型请求里不再出现旧口径。
  if (content.startsWith(LEGACY_NOTICE_PREFIX)) return `${NOTICE_PREFIX}${content.slice(LEGACY_NOTICE_PREFIX.length)}`;
  return `${NOTICE_PREFIX}${content}`;
}

/** 装配入口：仅对「由运行记录还原」的 user 消息（新标记或旧前缀）补回声明，其余消息原对象返回（字节不变）。 */
export function withTelemetryRecoveryNoticeForModel(messages: readonly Message[]): Message[] {
  if (!messages.some(isTelemetryRecoveredMessage)) return messages as Message[];
  return messages.map((m) =>
    isTelemetryRecoveredMessage(m) ? { ...m, content: withTelemetryRecoveryNotice(m.content) } : m);
}
