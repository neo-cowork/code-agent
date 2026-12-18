import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Message } from '../../../shared/contract';
import type { WorkspaceScope } from '../../../shared/contract/project';
import { resolveWorkspacePath } from '../../runtime/workspaceScope';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../skills/builtinFrontendSlides';
import type { SessionCommandTask } from './sessionCommandCenter';

const themes = ['corporate', 'minimal', 'bold-editorial'] as const;
type Theme = typeof themes[number];
export type PptSampleJob =
  | { stage: 'preview'; directory: string }
  | { stage: 'compose'; directory: string; theme: Theme };

interface PptSampleTarget {
  title: string;
  submissionKey: string;
}

const pptNoun = '(?:pptx?|powerpoint|幻灯片|演示稿|汇报)';
const zhRender = '(?:生成|制作|设计|绘制|手绘|自绘|画出|渲染|输出|出)';
const zhCount = '(?:[一二三两\\d]+\\s*[张种款套个页份]?\\s*)';
const zhQual = '(?:(?:不同|多种|多套|风格|主题|样式)\\s*)*';
const zhPrefix = `(?:(?:先|再|后台)\\s*|(?:用|使用|通过)\\s*[^，。！？；,;!?\\n]{1,24}?\\s*|(?:为|给|针对)\\s*[^，。！？；,;!?\\n]{0,24}?${pptNoun}[^，。！？；,;!?\\n]{0,16}?\\s*){0,3}`;
const zhLead = new RegExp(`^(${zhPrefix})${zhRender}\\s*(.+)$`, 'i');
const zhPptPrefix = new RegExp(pptNoun, 'i');
const zhPptSampleObj = new RegExp(`^.*${pptNoun}\\s*(?:的\\s*)?${zhCount}?(?:(?:${pptNoun}|不同|多种|多套|风格|主题|样式)\\s*)*(?:的\\s*)?(?:样张图?|预览图?)$`, 'i');
const zhPptCoverObj = new RegExp(`^.*${pptNoun}\\s*(?:的\\s*)?${zhCount}?(?:(?:${pptNoun}|不同|多种|多套|风格|主题|样式|封面)\\s*)*(?:的\\s*)?(?:封面图?|样张图?|预览图?)$`, 'i');
const zhGenericSampleObj = new RegExp(`^${zhCount}?${zhQual}(?:的\\s*)?(?:样张图?|(?:风格|主题)\\s*预览图?)$`, 'i');
const zhGenericCoverObj = new RegExp(`^(?:[三3]\\s*[张种款套个]\\s*)${zhQual}(?:的\\s*)?(?:(?:封面\\s*)?(?:样张图?|预览图?)|封面图?)$`, 'i');
const zhPrefixedCoverObj = new RegExp(`^${zhCount}?${zhQual}(?:的\\s*)?(?:(?:封面\\s*)?(?:样张图?|预览图?)|封面图?)$`, 'i');
const zhBareSample = new RegExp(`^(?:${pptNoun}\\s*(?:的\\s*)?)?${zhCount}?(?:(?:${pptNoun}|不同|风格|主题)\\s*)*(?:的\\s*)?(?:样张图?|(?:风格|主题|幻灯片|pptx?)\\s*预览图?)(?:\\s*(?:生成|制作|渲染))?$`, 'i');
const zhBareCover = new RegExp(`^${pptNoun}\\s*(?:的\\s*)?${zhCount}?(?:(?:${pptNoun}|不同|风格|主题|封面)\\s*)*(?:的\\s*)?(?:封面图?|样张图?|预览图?)(?:\\s*(?:生成|制作|渲染))?$`, 'i');
const enRender = '(?:generate|create|draw|render|design|make|produce|sketch)';
const enPpt = '(?:pptx?|powerpoint|slides?|deck|presentation)';
const enSample = new RegExp(`^(?:${enRender}\\s+)?(?:(?:three|3)\\s+)?(?:different\\s+)?(?:(?:${enPpt}\\s+)+(?:(?:theme|style)\\s+)?|(?:theme|style)\\s+)(?:samples?|previews?)(?:\\s+images?)?(?:\\s+for\\s+.*${enPpt}.*)?$`, 'i');
const enCover = new RegExp(`^${enRender}\\s+(?:(?:(?:three|3)\\s+)?(?:different\\s+)?(?:${enPpt}\\s+)+|(?:three|3)\\s+(?:different\\s+)?(?:(?:theme|style)\\s+)?)(?:covers?|cover\\s+(?:samples?|previews?)(?:\\s+images?)?|preview\\s+images?)(?:\\s+for\\s+.*${enPpt}.*)?$`, 'i');

// The lane can be shared and the plan can mention downstream uses. Only
// specialize a task whose own title names the deliverable of this step.
function matchesPptTarget(title: string, preview: boolean): boolean {
  const goal = title.trim().replace(/[。.!！]+$/, '');
  if (zhBareSample.test(goal) || enSample.test(goal)) return true;
  if (preview && (zhBareCover.test(goal) || enCover.test(goal))) return true;
  const lead = zhLead.exec(goal);
  if (lead) {
    const [, prefix, obj] = lead;
    if (zhPptSampleObj.test(obj) || zhGenericSampleObj.test(obj)) return true;
    if (preview && (zhPptCoverObj.test(obj) || zhGenericCoverObj.test(obj)
      || (zhPptPrefix.test(prefix) && zhPrefixedCoverObj.test(obj)))) {
      return true;
    }
  }
  if (preview) return false;
  return /(?:合成|生成|制作|导出|compose|build|create|export).*(?:pptx?|powerpoint|幻灯片|演示稿|deck|slides|presentation)(?:文件)?$/i.test(goal);
}

const themeDecisionPattern = /(?:选[定择]了?|选好(?:的|了)?|我选了?|最终用|决定用|\b(?:chose|chosen|selected|picked))\s*[:：]?\s*(corporate|minimal|bold-editorial|blueprint)\b/gi;
const pendingChoicePrefix = /(?:(?<!不)(?:再|然后|之后|随后|稍后|待会儿?|等会儿?)\s*(?:来|去|才|自己|亲自|由我|让我|慢慢)?|(?<!不)(?:是否|要不要|能不能|还没|尚未|未|不确定|考虑(?:要不要)?|纠结(?:要不要)?)\s*|\b(?:not(?:\s+yet)?|haven't|hasn't|didn't|whether|before|then|will)\s+)$/i;
const alternativeChoiceSuffix = /^(?:\s*(?:(?:的)?(?:风格|主题|样式|样张|版本)|(?:style|theme|sample)\b))?\s*(?:还是|或者?|\/|vs\.?|\bor\b|、\s*(?:corporate|minimal|bold-editorial|blueprint)\b|,\s*(?:corporate|minimal|bold-editorial|blueprint)\b[^.!?\n]*\b(?:or|vs)\b|(?:和|与|跟|\band\b)\s*(?:corporate|minimal|bold-editorial|blueprint)\b|等(?:风格|主题|哪))/i;

function hasAffirmativeThemeChoice(text: string): boolean {
  for (const match of text.matchAll(themeDecisionPattern)) {
    const start = match.index ?? 0;
    const before = text.slice(0, start);
    const clauseBefore = before.slice(before.search(/[^，。！？；,;!?\n]*$/));
    const after = text.slice(start + match[0].length);
    if (!pendingChoicePrefix.test(clauseBefore) && !alternativeChoiceSuffix.test(after)) {
      return true;
    }
  }
  return false;
}

function previewRequest(text: string): boolean {
  // Negation must apply to the previews themselves. Users can reject covers,
  // hand-drawing or another method while explicitly requesting samples.
  const declinesSamples = /(?:不用|不要|无需|跳过|不需要|别)\s*(?:先)?(?:给我)?(?:(?:看|展示|渲染|生成|提供)[^，。！？；\n]*|(?:做|出)?(?:风格|主题)?)(?:样张|预览)/.test(text)
    || /\b(?:skip|without|no)\s+(?:the\s+)?(?:style\s+|theme\s+)?(?:samples?|previews?)\b/i.test(text);
  // A pending choice between alternatives after preview is not a final choice.
  const chosenTheme = hasAffirmativeThemeChoice(text);
  return !declinesSamples && !chosenTheme && /pptx?|powerpoint|演示稿|幻灯片|slides?\b/i.test(text)
    && /样张|风格预览|主题预览|style samples|theme previews/i.test(text)
    && /先|选|挑|决定|before|first|choose|pick|decide/i.test(text)
    && !/(?<!不要|不用|无需|别)直接做|你定|just do it/i.test(text);
}

function selectedTheme(history: Message[]): Theme | undefined {
  const call = history.flatMap(m => m.role === 'assistant' ? m.toolCalls ?? [] : []).findLast(c =>
    /^(ask_user_question|AskUserQuestion)$/.test(c.name) && themes.every(t => JSON.stringify(c.arguments).includes(t)));
  if (!call) return;
  const answer = history.flatMap(m => m.toolResults ?? []).find(r => r.toolCallId === call.id && r.success);
  const label = answer?.output?.match(/^User responses:\n\[[^\]]+\]: (.*)$/)?.[1]?.trim().toLowerCase();
  return themes.find(t => label === t || (label?.startsWith(t) && /^[\s(（—–:：·/|]/.test(label.slice(t.length))));
}

export function pptSampleJob(
  request: string,
  sourceId: string,
  messages: Message[],
  scope: WorkspaceScope,
  tasks: () => SessionCommandTask[],
  target: PptSampleTarget,
): PptSampleJob | undefined {
  const wantsPreview = previewRequest(request);
  if (!matchesPptTarget(target.title, wantsPreview)) return;
  const list = tasks();
  let job: PptSampleJob;
  if (wantsPreview) {
    const suffix = createHash('sha256').update(sourceId).digest('hex').slice(0, 12);
    job = { stage: 'preview', directory: path.join(scope.primaryRoot, 'slides-' + suffix) };
  } else {
    // ChatInput wraps !send labels in the user's option confirmation.
    const action = request.match(/^我选择了建议项：『([^』]+)』。请按该选项的语义继续/)?.[1]
      ?? request.match(/^I selected the suggested option: "([^"]+)"\. Please continue/)?.[1]
      ?? request.trim();
    const resume = /^(?:继续|continue)[。！!.]?$/i.test(action);
    const composeIntent = /(?:合成|生成|制作|导出|出|compose|build|generate|export)/i.test(action)
      && /(?:pptx?|powerpoint|幻灯片|演示稿|deck|slides|presentation)/i.test(action)
      && !/(?:不要|不用|取消|停止|don't|cancel|stop)/i.test(action);
    if (!resume && !composeIntent) return;
    const previous = list.findLast(t => t.options?.pptSample !== undefined);
    const preview = previous?.options?.pptSample;
    if (previous?.status !== 'completed' || preview?.stage !== 'preview') return;
    const start = messages.findIndex(m => m.id === previous.approvalQuoteMessageId);
    const end = messages.findIndex(m => m.id === sourceId);
    if (start < 0 || end <= start) return;
    const history = messages.slice(start + 1, end).filter(m => m.visibility !== 'rewound');
    if (history.some(m => m.role === 'user' && !m.isMeta)) return;
    const theme = selectedTheme(history);
    if (!theme || themes.some(t => t !== theme && action.toLowerCase().includes(t))) return;
    if (!resume) {
      const requestsNewDeck = /(?:一[份套个]|新的|全新|另一|另外|换[一个套份]|改做|重做|\b(?:a\s+new|new|another)\b)/i.test(action);
      const continuesPreview = /(?:继续|选好|选定|所选|刚才|这套|整套|完整|按(?:刚才|上面|该|这个)|continue|selected|chosen|full|complete|this\s+deck|that\s+(?:theme|style))/i.test(action)
        || (/(?:合成|\bcompose\b)/i.test(action) && action.toLowerCase().includes(theme));
      if (requestsNewDeck || !continuesPreview) return;
    }
    job = { stage: 'compose', directory: preview.directory, theme };
  }
  const dir = job.directory;
  if (list.some(t => t.options?.pptSample?.stage === job.stage
    && t.options.pptSample.directory === dir
    && t.submissionKey !== target.submissionKey
    && t.status !== 'failed' && t.status !== 'cancelled')) return;
  if (path.dirname(dir) !== scope.primaryRoot || /[<>\r\n]/.test(dir)) return;
  for (const candidate of [dir, path.join(dir, 'slides.json'), path.join(dir, 'theme-samples'),
    ...themes.map(t => samplePath(dir, t)), outputPath(dir)]) {
    if (resolveWorkspacePath(scope, candidate, 'read_write')?.canonicalPath !== candidate) return;
  }
  return job;
}

function samplePath(dir: string, theme: Theme): string {
  return path.join(dir, 'theme-samples', theme + '.png');
}

function outputPath(dir: string): string {
  return path.join(dir, path.basename(dir) + '.pptx');
}

function images(dir: string): string {
  return themes.map(t => `![${t}](<${samplePath(dir, t)}>)`).join('\n\n');
}

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function pptSamplePlan(job: PptSampleJob): string {
  const base = FRONTEND_SLIDES_BUILTIN_SKILLS[0].basePath;
  if (!base) return FRONTEND_SLIDES_BUILTIN_SKILLS[0].promptContent;
  const dir = job.directory;
  const command = (script: string) => `node ${quote(path.join(base, 'scripts', script))} ${quote(dir)}`;
  const limits = 'Use only the packaged frontend-slides workflow below. No environment probes, custom scripts, image generation, questions or retries. Report errors honestly.';
  if (job.stage === 'compose') {
    return [limits, 'Keep slides.json unchanged. Run exactly this Bash command once:',
      command('merge-to-pptx-hybrid.mjs') + ' --text-only --theme ' + job.theme,
      `On success return [PPTX](<${outputPath(dir)}>) and backgrounds were skipped.`].join('\n');
  }
  return [limits, 'Preview only. Do not compose the final deck.',
    `First use Write to prepare ${path.join(dir, 'slides.json')} for the full requested deck in the user language.`,
    'When facts or figures are missing, write a qualitative review using concrete evaluation criteria and proposed actions.',
    'Do not invent results, numbers, sources, examples or placeholders. State the limits of the supplied information on the cover.',
    'JSON array, sequential index from 1, layout "cover" first, then "content". Each slide has index, layout, title, subtitle, bullets (string array), footnote.',
    'Keep titles short and on one line. Put metrics in bullets. For content slides set subtitle and footnote to empty strings.',
    'Slide 2 must have a real content title and three short substantive bullets.',
    'After Write succeeds run exactly this Bash command once:',
    command('theme-samples.mjs'),
    'If available:false report preview unavailable with the three text style descriptions and stop. If available:true return only these three Markdown images, keeping angle brackets:', images(dir)].join('\n');
}

export function pptSampleReport(task: SessionCommandTask): string {
  const job = task.options?.pptSample;
  if (!job || task.resultDisplayText !== undefined) return '';
  if (job.stage === 'compose') return `\nDeliver the completed ${job.theme} deck as a Markdown file link with angle brackets. Do not ask again.`;
  if (!themes.every(t => task.resultText?.includes(samplePath(job.directory, t)))) return '';
  return [
    '',
    'Show these three Markdown images verbatim in one assistant message BEFORE calling AskUserQuestion once for style (labels corporate, minimal, bold-editorial, recommended).',
    'Preserve angle brackets. Describe only the actual palette differences: blue accent on pale background for corporate, white with dark accent for minimal, dark with amber accent for bold-editorial.',
    'After selection omit file paths and only confirm and offer [用 <theme> 合成整套 PPT](!send) with the chosen theme substituted.',
    images(job.directory),
  ].join('\n');
}
