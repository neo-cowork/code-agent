import type { AgentRunOptions } from '../research/types';
import type { Message } from '../../shared/contract';
import { ASK_USER_QUESTION_TOOL_NAMES } from '../../shared/constants/tools';

export type BackgroundRunOptions = AgentRunOptions & { confirmBeforeRun?: boolean };

// Admission records the lane policy only. The lane may never request permission.
export function approvalReceipt(options: BackgroundRunOptions | undefined, locale: 'zh' | 'en'): string {
  if (!options?.confirmBeforeRun) return '';
  return locale === 'en'
    ? ' Before each action requiring permission, the task will wait for your approval. This receipt does not confirm an approval card exists.'
    : '每次需要权限的操作前，任务都会暂停，等你批准后再执行。交接回执不代表审批卡已生成。';
}

// 宁宽勿窄：误中只是照旧多问一次，漏掉才会违背用户的要求。
const ASKS_FIRST = new RegExp([
  '批准|审批|同意|授权|许可|准许|允许|确认|请示|征求|过目|点头|擅自|说一声|暂停|停(?:下|一下)',
  '(?:先|要|再|来|得|都)问|问(?:我|一下|过|问)|经(?:过)?我|等我|我(?:来)?(?:点|决定|说了算)|我.{0,8}再',
  '先(?:给|让|跟|和|告诉|通知)我?|让我(?:看|审|定)|前(?:都|要|先|得|请|必须)*(?:告诉|通知|跟|和|给|让)我',
  '先别|先不要|(?:别|不要|不准|不许)(?:直接|马上|立刻|自己|自动)',
].join('|'), 'u');
const ASKS_FIRST_EN = /\b(?:approv\w*|confirm\w*|permission|consent|authori[sz]\w*|ask(?:s|ing)?|check (?:with|in)|sign[- ]?off|go[- ]ahead|before|prior to|until|wait|pause|let me|me first|by me|hold off|don['’]t (?:just|do|run|start|execute))\b/iu;
const SHORT_REPLY = 20;
const REFERS_BACK = /(?:按|照)(?:你|这|上|刚)|你(?:刚|说|提|列)|刚才|上面|as you|your (?:plan|suggestion)|\babove\b/iu;
// 中英文以外的字母：认不出意思，按「可能要求过」处理。
const OTHER_SCRIPT = /[^\P{L}\p{Script=Han}A-Za-z]/u;

/**
 * 模型给后台任务加「运行前先问」时，核对用户有没有可能真这么要求过。只有明确没提过才返回 false，
 * 拿不准（取不到原话、回答过提问卡、别的语言）一律算要求过：多问一次比漏掉用户的要求好。
 * 用户只回一句「好」或说「按你说的」时，意思在它回复的那条助手消息里，那条也算。
 */
export function userMayWantApproval(messages: readonly Message[]): boolean {
  const visible = messages.filter((message) => !message.isMeta);
  const spoken = visible.filter((message) => message.role === 'user');
  if (!spoken.length || visible.some((message) => message.toolCalls?.some((call) => ASK_USER_QUESTION_TOOL_NAMES.some((name) => name === call.name)))) return true;
  const repliedTo = spoken.filter(({ content }) => content.trim().length <= SHORT_REPLY || REFERS_BACK.test(content))
    .map((message) => visible.slice(0, visible.indexOf(message)).findLast(({ role, content }) => role === 'assistant' && content.trim()));
  return [...spoken, ...repliedTo].some((message) => {
    const text = message?.content ?? '';
    return ASKS_FIRST.test(text) || ASKS_FIRST_EN.test(text) || OTHER_SCRIPT.test(text);
  });
}
