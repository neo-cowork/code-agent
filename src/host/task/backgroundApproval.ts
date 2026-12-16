import type { AgentRunOptions } from '../research/types';
import type { Message } from '../../shared/contract';
import { buildPackedManualPreferences, buildPackedUserDirectives } from '../utils/seedMemoryInjector';
import { discoverAgentFilesCached } from '../context/agentsDiscovery';
import { ASK_USER_QUESTION_TOOL_NAMES } from '../../shared/constants/tools';

export type BackgroundRunOptions = AgentRunOptions & { confirmBeforeRun?: boolean };

// Admission records the lane policy only. The lane may never request permission.
export function approvalReceipt(options: BackgroundRunOptions | undefined, locale: 'zh' | 'en'): string {
  if (!options?.confirmBeforeRun) return '';
  return locale === 'en'
    ? ' Before each action requiring permission, the task will wait for your approval. This receipt does not confirm an approval card exists.'
    : '每次需要权限的操作前，任务都会暂停，等你批准后再执行。交接回执不代表审批卡已生成。';
}

// 具体说法列不完，所以反过来认：要求「先问我」的话总会用到这些表示先后、条件、批准的字词，一个都没有才算没提过。
// 误中只是照旧多问一次，漏掉才会违背用户的要求，所以宁宽勿窄。
const ORDER_OR_CONSENT = /先|前|才|再|等|停|后我|後我|[问問]|批|[审審]|准|準|[许許]|同意|授[权權]|[确確][认認]|[请請]示|[征徵]求|[过過]目|[点點][头頭]|擅自|逐|每一?[步次条條个個]|[说說](?:一[声聲]|可以|好|行)|[经經](?:[过過])?我|我(?:看|[点點]|[说說]|[来來]|决定|決定)|[让讓]我|由我|(?:别|別|不要|不准|不得)(?:直接|[马馬]上|立刻|自己|自行|自[动動])|没问题|沒問題/u;
const ORDER_OR_CONSENT_EN = /\b(?:ok(?:ay)?|yes|approv\w*|confirm\w*|permission|consent|authori[sz]\w*|ask(?:s|ing)?|check (?:with|in)|sign[- ]?off|go[- ]ahead|green light|before|prior|until|till|unless|wait|pause|stop|hold|first|only|once|if|i|let me|show me|by me|with me|every|each|manual\w*|review|don['’]t|do not|never|without)\b/iu;
// 「不要先看内容」说的是别去看，不是要求先问。
const NOT_FIRST_LOOK = /不(?:要|用|必)先(?:看|读|讀|打开|打開|检查|檢查)/gu;
// 中英文以外的字母：认不出意思，按「可能要求过」处理。
const OTHER_SCRIPT = /[^\P{L}\p{Script=Han}A-Za-z]/u;
const SHORT_REPLY = 20;
const REFERS_BACK = /(?:按|照)(?:你|这|這|上|刚|剛)|你(?:刚|剛|说|說|提|列)|刚才|剛才|上面|as you|your (?:plan|suggestion)|\babove\b/iu;

function mayAskFirst(text: string): boolean {
  return ORDER_OR_CONSENT.test(text.replace(NOT_FIRST_LOOK, '')) || ORDER_OR_CONSENT_EN.test(text) || OTHER_SCRIPT.test(text);
}

/**
 * 模型给后台任务加「运行前先问」时，核对用户有没有可能真这么要求过。只有明确没提过才返回 false，
 * 拿不准（取不到原话、对话压缩过、带附件、回答过提问卡、别的语言）一律算要求过。
 * 用户只回一句「好」或说「按你说的」时，意思在它回复的那条助手消息里，那条也算。
 * standing 是模型同样看得到的长期要求：设置里手写的偏好、长期规则、项目说明文件。
 */
export function userMayWantApproval(messages: readonly Message[], standing: readonly string[] = []): boolean {
  const visible = messages.filter((message) => !message.isMeta);
  const spoken = visible.filter((message) => message.role === 'user');
  if (!spoken.length || spoken.some((message) => message.attachments?.length) || messages.some((message) => message.compaction)) return true;
  if (visible.some((message) => message.toolCalls?.some((call) => ASK_USER_QUESTION_TOOL_NAMES.some((name) => name === call.name)))) return true;
  const repliedTo = spoken.filter(({ content }) => content.trim().length <= SHORT_REPLY || REFERS_BACK.test(content))
    .map((message) => visible.slice(0, visible.indexOf(message)).findLast(({ role, content }) => role === 'assistant' && content.trim()));
  return [...standing, ...[...spoken, ...repliedTo].map((message) => message?.content ?? '')].some(mayAskFirst);
}

/** 用户写在对话以外、前台模型也看得到的长期要求。 */
export async function loadStandingRequests(projectPath: string, sessionId: string): Promise<string[]> {
  const scope = { projectPath, sessionId };
  const [preferences, directives, instructions] = await Promise.all([
    buildPackedManualPreferences(scope), buildPackedUserDirectives(scope), discoverAgentFilesCached(projectPath),
  ]);
  // 只取条目正文：外层说明是 Neo 自己写的，不是用户的话。
  return [...[preferences, directives].flatMap((pack) => pack?.packed.items.map((item) => item.content) ?? []), ...instructions.files.map((file) => file.content)];
}
