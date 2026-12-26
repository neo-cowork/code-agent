import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Message } from '../../../shared/contract';
import { normalizeUserQuestionOption, type UserQuestionOption } from '../../../shared/contract/askUserQuestion';
import type { WorkspaceScope } from '../../../shared/contract/project';
import { PPT_STEP_JUDGE } from '../../../shared/constants';
import { callOpensUserQuestionCard } from '../../../shared/constants/tools';
import { extractPresentationSlideText } from '../../../shared/ooxml/presentationPackageIndex';
import { quickTask } from '../../model/quickModel';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';
import type { Logger } from '../../protocol/tools';
import { detectTaskFeatures } from '../../prompts/systemReminders';
import { resolveWorkspacePath } from '../../runtime/workspaceScope';
import { loadPresentationPackageIndex } from '../../tools/artifacts/presentationPackageIndex';
import { createLogger } from '../infra/logger';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../skills/builtinFrontendSlides';
import { buildPptStepPrompt, parsePptStep } from './pptStepPrompt';
import type { SessionCommandTask } from './sessionCommandCenter';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';

const wakeLogger = createLogger('PptSampleWake');

const themes = ['corporate', 'minimal', 'bold-editorial'] as const;
type Theme = typeof themes[number];
export type PptSampleJob =
  | { stage: 'preview'; directory: string; prepared?: true; source?: string }
  | { stage: 'compose'; directory: string; theme: Theme };

interface PptSampleTarget {
  title: string;
  plan: string;
  laneKey: string;
  submissionKey: string;
}

/** Labels are asked for as written in `themes`; an English reply may still title-case them ("Bold Editorial"). */
const themeText = (text: string) => text.toLowerCase().replace(/bold\s+editorial/g, 'bold-editorial');

const isStyleQuestion = (call: { name: string; arguments: unknown }) => {
  if (!/^(ask_user_question|AskUserQuestion)$/.test(call.name)) return false;
  const asked = themeText(JSON.stringify(call.arguments));
  return themes.every(t => asked.includes(t));
};

/** The theme a text names, when it names exactly one. */
const onlyTheme = (text: string): Theme | undefined => {
  const named = themes.filter(t => themeText(text).includes(t));
  return named.length === 1 ? named[0] : undefined;
};

/**
 * The style question also offers "just build it in the recommended style" beside the three themes. That choice means
 * the option marked as recommended, or the one theme its own description names. Any other option names no theme.
 */
function recommendedTheme(args: Record<string, unknown>, answer: string): Theme | undefined {
  const questions = Array.isArray(args.questions) ? args.questions as Array<{ options?: UserQuestionOption[] } | null> : [];
  const options = questions.flatMap(q => Array.isArray(q?.options) ? q.options : [])
    .filter(o => typeof o?.label === 'string').map(normalizeUserQuestionOption);
  const chosen = options.find(o => themeText(o.label).trim() === answer);
  if (!chosen || !(chosen.recommended || /推荐|recommended/i.test(chosen.label))) return undefined;
  return options.filter(o => o.recommended).map(o => onlyTheme(o.label)).find(Boolean) ?? onlyTheme(chosen.description ?? '');
}

function selectedTheme(history: readonly Message[]): Theme | undefined {
  const call = history.flatMap(m => m.role === 'assistant' ? m.toolCalls ?? [] : []).findLast(isStyleQuestion);
  if (!call) return;
  const answer = history.flatMap(m => m.toolResults ?? []).find(r => r.toolCallId === call.id && r.success);
  const label = themeText(answer?.output?.match(/^User responses:\n\[[^\]]+\]: (.*)$/)?.[1]?.trim() ?? '');
  return themes.find(t => label === t || (label.startsWith(t) && /^[\s(（—–:：·/|]/.test(label.slice(t.length))))
    ?? recommendedTheme(call.arguments, label);
}

/**
 * The style question answered since the last user turn, bound to the completed preview whose samples were shown
 * with it: one message can hold previews of several decks, and the newest of them need not be the one chosen.
 */
function answeredPreview(list: SessionCommandTask[], messages: Message[], sourceId: string) {
  const live = messages.filter(m => m.visibility !== 'rewound');
  const end = live.findIndex(m => m.id === sourceId);
  let ask = end - 1;
  for (; ask >= 0; ask -= 1) {
    const m = live[ask];
    if (m.role === 'user' && !m.isMeta) return;
    if (m.role === 'assistant' && m.toolCalls?.some(isStyleQuestion)) break;
  }
  if (end < 0 || ask < 0) return;
  const theme = selectedTheme(live.slice(ask, end));
  if (!theme) return;
  const turnStart = live.findLastIndex((m, i) => i < ask && m.role === 'user' && !m.isMeta);
  const shown = live.slice(turnStart + 1, ask + 1).map(m => m.content).join('\n');
  for (const task of [...list].reverse()) {
    const job = task.options?.pptSample;
    if (task.status !== 'completed' || job?.stage !== 'preview') continue;
    if (!themes.every(th => shown.includes(samplePath(job.directory, th)))) continue;
    const request = messages.find(m => m.id === task.approvalQuoteMessageId)?.content;
    return request === undefined ? undefined : { directory: job.directory, theme, request };
  }
  return undefined;
}

/** A slides.json the delegated plan names that already holds slides in the workspace, and whether one is a content slide. */
function preparedDeck(plan: string, scope: WorkspaceScope): { file: string; content: boolean } | undefined {
  for (const match of plan.matchAll(/slides\.json/g)) {
    const before = plan.slice(0, (match.index ?? 0) + match[0].length);
    // Paths may contain spaces: try each place an absolute path can start, longest first, then a bare relative token.
    const starts = [...before.matchAll(/(?:^|[\s"'`<(（「『：:])(?=\/)/g)].map(m => (m.index ?? 0) + m[0].length);
    const relative = /[^\s"'`<>()（）「」『』，。；：,;/][^\s"'`<>()（）「」『』，。；：,;]*$/.exec(before)?.[0];
    for (const raw of [...starts.map(start => before.slice(start)), ...(relative ? [relative] : [])]) {
      const file = resolveWorkspacePath(scope, path.isAbsolute(raw) ? raw : path.join(scope.primaryRoot, raw), 'read_write')?.canonicalPath;
      if (!file || path.basename(file) !== 'slides.json') continue;
      try {
        const slides: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (Array.isArray(slides) && slides.length > 0) {
          // theme-samples.mjs renders the first non-cover slide and falls back to the cover.
          return { file, content: slides.some(s => typeof s === 'object' && s !== null && (s as { layout?: unknown }).layout !== 'cover') };
        }
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

type Judged = { step: 'PREVIEW' | 'COMPOSE' | 'OTHER'; provider?: string; model?: string } | { reason: string };

async function judgeStep(prompt: string, composeOffered: boolean, signal: AbortSignal): Promise<Judged> {
  try {
    const answer = await quickTask(prompt, PPT_STEP_JUDGE.MAX_TOKENS,
      AbortSignal.any([signal, AbortSignal.timeout(PPT_STEP_JUDGE.TIMEOUT_MS)]), { literalText: true });
    const step = answer.success ? parsePptStep(answer.content, composeOffered) : undefined;
    if (step) return { step, provider: answer.provider, model: answer.model };
    return { reason: answer.success ? 'unrecognized_answer: ' + (answer.content ?? '') : String(answer.failureReason) };
  } catch (error) {
    return { reason: `judge_error: ${String(error)}` };
  }
}

/**
 * Which packaged step, if any, replaces this delegated plan. `running` means the same step of this request is
 * already open in another task, so the caller reuses it instead of starting the model's own plan. `unresolved`
 * means the judge gave no usable answer, so neither the packaged step nor the drafted plan may run.
 * What a task is for cannot be read off its wording, so the quick model reads the user's message and the task.
 * The host only checks facts it owns: the answered style question, the earlier preview and the workspace paths.
 */
export async function pptSampleRoute(
  request: string,
  sourceId: string,
  messages: Message[],
  scope: WorkspaceScope,
  tasks: () => SessionCommandTask[],
  target: PptSampleTarget,
  { signal, logger }: { signal: AbortSignal; logger: Pick<Logger, 'info' | 'warn'> },
): Promise<{ job: PptSampleJob } | { running: SessionCommandTask } | { unresolved: string } | undefined> {
  const list = tasks();
  const earlier = answeredPreview(list, messages, sourceId);
  // Same PPT signal as the reminder that tells the foreground to delegate the samples.
  if (!earlier && !detectTaskFeatures(request).isPPTTask) return;
  const prompt = buildPptStepPrompt({
    request, title: target.title, plan: target.plan, earlier: earlier && { request: earlier.request, choice: earlier.theme },
  });
  // No answer is not OTHER: the drafted plan may be the very drawing this workflow replaces. Ask once more, then stop.
  let judged = await judgeStep(prompt, Boolean(earlier), signal);
  if ('reason' in judged) {
    logger.warn('PPT step judge gave no answer; asking once more', { reason: judged.reason });
    judged = await judgeStep(prompt, Boolean(earlier), signal);
  }
  if ('reason' in judged) {
    logger.warn('PPT step judge gave no answer; not starting the delegation', { reason: judged.reason });
    return { unresolved: judged.reason };
  }
  const { step } = judged;
  logger.info('PPT step judged', { step, provider: judged.provider, model: judged.model, composeChoice: earlier?.theme });
  let job: PptSampleJob;
  if (step === 'PREVIEW') {
    // A deck the foreground already wrote is rendered as is when it has a content slide to sample. A cover-only
    // deck stays untouched and seeds a new deck. Otherwise each lane of this request gets its own deck.
    const prepared = preparedDeck(target.plan, scope);
    const suffix = createHash('sha256').update(sourceId + '\n' + target.laneKey).digest('hex').slice(0, 12);
    job = prepared?.content ? { stage: 'preview', directory: path.dirname(prepared.file), prepared: true }
      : { stage: 'preview', directory: path.join(scope.primaryRoot, 'slides-' + suffix), ...(prepared ? { source: prepared.file } : {}) };
  } else if (step === 'COMPOSE' && earlier) {
    // Naming another theme now overrides the answered question; leave that to the model's own plan.
    if (themes.some(t => t !== earlier.theme && themeText(request).includes(t))) return;
    job = { stage: 'compose', directory: earlier.directory, theme: earlier.theme };
  } else {
    return;
  }
  const dir = job.directory;
  const running = list.find(t => t.options?.pptSample?.stage === job.stage
    && t.options.pptSample.directory === dir
    && t.submissionKey !== target.submissionKey
    && (t.status === 'running' || t.status === 'queued'));
  if (running) return { running };
  if (/[<>\r\n]/.test(dir) || (job.stage === 'preview' && !job.prepared && path.dirname(dir) !== scope.primaryRoot)) return;
  for (const candidate of [dir, path.join(dir, 'slides.json'), path.join(dir, 'theme-samples'),
    ...themes.map(t => samplePath(dir, t)), outputPath(dir)]) {
    if (resolveWorkspacePath(scope, candidate, 'read_write')?.canonicalPath !== candidate) return;
  }
  return { job };
}

function samplePath(dir: string, theme: Theme): string {
  return path.join(dir, 'theme-samples', theme + '.png');
}

/** Same name the merge script would pick; passed to it explicitly so the delivered link always matches. */
function outputPath(dir: string): string {
  const name = path.basename(dir) === 'slide-deck' ? path.basename(path.dirname(dir)) : path.basename(dir);
  return path.join(dir, name + '.pptx');
}

export function pptSampleRequestedOutputs(job: PptSampleJob): RequestedOutputs {
  return {
    hostOwned: true,
    inputs: [],
    outputs: job.stage === 'preview'
      ? themes.map(theme => ({ format: 'png', file: samplePath(job.directory, theme) }))
      : [{ format: 'pptx', file: outputPath(job.directory) }],
  };
}

function imageBlock(files: readonly string[]): string {
  return files.map(file => `![${path.basename(file, '.png')}](<${file}>)`).join('\n\n');
}

function images(dir: string): string {
  return imageBlock(themes.map(t => samplePath(dir, t)));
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
      command('merge-to-pptx-hybrid.mjs') + ' --text-only --theme ' + job.theme + ' --output ' + quote(outputPath(dir)),
      `On success return only [PPTX](<${outputPath(dir)}>).`].join('\n');
  }
  const render = ['Run exactly this Bash command once:', command('theme-samples.mjs'),
    'If available:false report preview unavailable with the three text style descriptions and stop. If available:true return only these three Markdown images, keeping angle brackets:', images(dir)];
  if (job.prepared) {
    return [limits, 'Preview only. Do not compose the final deck.', `${path.join(dir, 'slides.json')} is already prepared. Keep it unchanged.`, ...render].join('\n');
  }
  return [limits, 'Preview only. Do not compose the final deck.',
    `First use Write to prepare ${path.join(dir, 'slides.json')} for the full requested deck in the user language.`,
    ...(job.source ? [`Start from the slides in ${job.source} and keep that file unchanged. It has no content slide yet.`] : []),
    'When facts or figures are missing, write a qualitative review using concrete evaluation criteria and proposed actions.',
    'Do not invent results, numbers, sources, examples or placeholders. State the limits of the supplied information once, in the cover footnote only.',
    'Content slides give criteria and actions only. They never mention missing data or later replacement, and no slide uses 待补, 待填写, 占位, 示例数据, TBD or placeholder.',
    'JSON array, sequential index from 1, layout "cover" first, then "content". Each slide has index, layout, title, subtitle, bullets (string array), footnote.',
    'Keep titles short and on one line. Put metrics in bullets. For content slides set subtitle and footnote to empty strings.',
    'Slide 2 must cover the first topic the user listed, not an overview or usage note, with a real content title and three short substantive bullets.',
    'After Write succeeds:', ...render].join('\n');
}

/** Slides in the deck the merge reads; undefined when slides.json is not a readable array. */
function slideCount(dir: string): number | undefined {
  try {
    const slides: unknown = JSON.parse(readFileSync(path.join(dir, 'slides.json'), 'utf8'));
    return Array.isArray(slides) && slides.length > 0 ? slides.length : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The foreground still holds its own drafted plan, and its task list may repeat it: file names, page lists and
 * figures the packaged step never produces. Tell it what the host dispatched instead and to repeat nothing else.
 */
export function pptSampleReceipt(job: PptSampleJob): string {
  if (job.stage === 'compose') {
    const count = slideCount(job.directory);
    const deck = count ? `full ${count}-slide deck` : 'full deck';
    return `The host replaced the drafted plan with the packaged merge of this deck in the ${job.theme} theme.`
      + ` Until it reports back, say only that the ${job.theme} style is being composed into the ${deck}.`
      + ' The file names, folders, page titles and figures in the drafted plan and the task list do not apply: name none of them.';
  }
  return 'The host replaced the drafted plan with the packaged preview: the first content slide of this deck rendered once in each of the corporate, minimal and bold-editorial themes. Refer to the samples only by these theme names.';
}

/**
 * The composed deck as delivered: the merge output the host named, written after this task started and read back
 * from the file itself, so the report states only what the user receives. Undefined when no such deck is there.
 */
export async function composedDeck(task: SessionCommandTask): Promise<{ file: string; theme: Theme; titles: string[] } | undefined> {
  const job = task.options?.pptSample;
  if (job?.stage !== 'compose') return undefined;
  const file = outputPath(job.directory);
  try {
    if (statSync(file).mtimeMs < task.createdAt) return undefined;
    const { index, zip } = await loadPresentationPackageIndex(file);
    // The merge writes each slide's title as its first text.
    const titles = await Promise.all(index.map(async entry =>
      extractPresentationSlideText(await zip.files[entry.slidePartName].async('string'))[0] ?? ''));
    return titles.every(Boolean) ? { file, theme: job.theme, titles } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The compose button in the UI language. The wake prompt asks for it and the reply cleanup keeps it, both from here.
 * The click sends this text, so each one must name a slide deck in words `detectTaskFeatures` knows.
 */
const composeLinks = {
  zh: (theme: string) => `[用 ${theme} 合成整套 PPT](!send)`,
  en: (theme: string) => `[Build the full slide deck in the ${theme} style](!send)`,
};
const composeLink = (theme: string) => composeLinks[resolveSessionTaskResultLocale()](theme);
const styleChosen = {
  zh: (theme: string) => `已选定 ${theme} 风格，点下面的按钮就开始合成整套 PPT。`,
  en: (theme: string) => `The deck will use the ${theme} style. Press the button below to start building it.`,
};

/** The samples of the completed packaged preview this wake reports, and the messages written in the wake so far. */
function previewWake(messages: readonly Message[]): { samples: string[]; replies: readonly Message[] } | undefined {
  const index = messages.findLastIndex(message => message.role === 'user');
  const metadata = messages[index]?.metadata;
  if (metadata?.relayedInput?.source !== 'background-wake' || !metadata.pptSamples?.length) return undefined;
  return { samples: metadata.pptSamples, replies: messages.slice(index + 1) };
}

/**
 * Keeps the host-mandated compose button for the theme chosen in a completed packaged preview wake, always in the
 * UI language: the skill text in the same context shows the Chinese one. Any other action link is not kept.
 */
export function pptSampleComposeAction(messages: readonly Message[]): ((link: string) => string | undefined) | undefined {
  const theme = selectedTheme(previewWake(messages)?.replies ?? []);
  if (!theme) return undefined;
  const accepted = Object.values(composeLinks).map(link => link(theme).toLowerCase());
  return link => accepted.includes(link.toLowerCase()) ? composeLink(theme) : undefined;
}

// The chat also renders a bare absolute PNG path with spaces (normalizeLocalPngImages in the renderer).
const MARKDOWN_IMAGE = /!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\s]+|(?:\/|[a-z]:[/\\])[^()<>\r\n\t"?#]*?\.png))\)/gi;
/** Any image link that ends at one of the samples, however its path is written. */
const SAMPLE_IMAGE = new RegExp(`!\\[[^\\]\\n]*\\]\\((?:(?!!\\[)[^\\n])*?theme-samples[/\\\\](?:${themes.join('|')})\\.png>?\\)`, 'g');

/** What the chat shows as one text of this message: its ordered text parts, or the content when there are none. */
function shownTexts(message: Message): string[] {
  const parts = message.contentParts?.some(part => part.type === 'tool_call') ? message.contentParts : [];
  const texts = parts.flatMap(part => part.type === 'text' && part.text.trim() ? [part.text] : []);
  return texts.length ? texts : [message.content];
}

/**
 * The style question must not open without the samples it asks about. When the model leaves any of the three out of
 * a preview wake's question message, or its text is about to be hidden as stray narration, the host puts all three
 * into that same message, so the chat needs no second copy of the task report.
 */
export function showPptSamples(messages: readonly Message[], message: Message): void {
  const wake = previewWake(messages);
  if (!wake || !message.toolCalls?.some(callOpensUserQuestionCard)) return;
  const showsAll = (text: string) => {
    const shown = new Set([...text.matchAll(MARKDOWN_IMAGE)].map(([, angled, bare]) => angled ?? bare));
    return wake.samples.every(file => shown.has(file));
  };
  const hidden = message.metadata?.narrationSuppressed === true;
  if (!hidden && shownTexts(message).some(showsAll)) return;
  const earlier = wake.replies.filter(reply => reply.role === 'assistant' && !reply.isMeta && !reply.metadata?.narrationSuppressed);
  if (earlier.some(reply => shownTexts(reply).some(showsAll))) return;
  // A sample the model did include may have a relative or encoded path; drop it so each one appears exactly once.
  const words = hidden ? '' : shownTexts(message).join('\n\n')
    .replace(SAMPLE_IMAGE, '').replace(/\n{3,}/g, '\n\n').trim();
  message.content = [words, imageBlock(wake.samples)].filter(Boolean).join('\n\n');
  if (message.contentParts) {
    message.contentParts = [{ type: 'text', text: message.content }, ...message.contentParts.filter(part => part.type !== 'text')];
  }
  // The provider's raw copy of this reply no longer matches what was shown.
  delete message.responsesOutput;
  if (hidden) delete message.metadata?.narrationSuppressed;
  wakeLogger.info('PPT samples added to the style question', { messageId: message.id, hidden, hadText: words !== '' });
}

/**
 * The wake ends with this reply, and the chosen deck is only built after the user's click. When the model wrote
 * something else than the button it was told to end with, the host adds it.
 */
export function offerPptCompose(messages: readonly Message[], message: Message): void {
  const theme = selectedTheme(previewWake(messages)?.replies ?? []);
  if (!theme || !message.content.trim() || message.content.includes(composeLink(theme))) return;
  message.content = `${message.content.trimEnd()}\n\n${composeLink(theme)}`;
  if (message.contentParts) message.contentParts = [{ type: 'text', text: message.content }];
  delete message.responsesOutput;
  wakeLogger.info('Compose button added to the reply after the style choice', { messageId: message.id, theme });
}

/**
 * How the host ends the wake when the model goes on to a step this report turn cannot run after the style is chosen:
 * the deck starts with the user's click, so nothing is left to do here. Undefined while no style is chosen.
 */
export function pptStyleChosenReply(messages: readonly Message[]): string | undefined {
  const theme = selectedTheme(previewWake(messages)?.replies ?? []);
  return theme && `${styleChosen[resolveSessionTaskResultLocale()](theme)}\n\n${composeLink(theme)}`;
}

/** The three sample files a completed packaged preview reports; undefined for any other task or state. */
export function pptSampleImages(task: SessionCommandTask): string[] | undefined {
  const job = task.options?.pptSample;
  if (job?.stage !== 'preview' || task.status !== 'completed' || task.resultDisplayText !== undefined) return undefined;
  const files = themes.map(t => samplePath(job.directory, t));
  return files.every(file => task.resultText?.includes(file)) ? files : undefined;
}

/** The deck a merge step still owes when its result goes to the model: composedDeck found none. A preview owes no file. */
export function undeliveredDeck(job: PptSampleJob): string[] {
  return job.stage === 'compose' ? [outputPath(job.directory)] : [];
}

export function pptSampleReport(task: SessionCommandTask): string {
  const job = task.options?.pptSample;
  if (!job || task.resultDisplayText !== undefined) return '';
  if (job.stage === 'compose') {
    // A delivered deck is reported by the host itself (composedDeck); reaching the model means there is none.
    return `\nThe host found no deck written by this task at <${outputPath(job.directory)}>. In the user's language, say that the ${job.theme} deck was not delivered this time.`
      + ' Do not describe slides, figures or files, and do not ask again.';
  }
  const samples = pptSampleImages(task);
  if (!samples) {
    return '\nDo not show preview images or ask the user to choose a style.';
  }
  return [
    '',
    'Show these three Markdown images verbatim in one assistant message BEFORE calling AskUserQuestion once for style (labels corporate, minimal, bold-editorial, recommended).',
    'These three images are the only outputs of this step and replace any filename checklist later in this message. Do not add file links or paths or report the PPTX as missing.',
    'Preserve angle brackets. Describe only the actual palette differences: blue accent on pale background for corporate, white with dark accent for minimal, dark with amber accent for bold-editorial.',
    `After the user answers, call no more tools. Reply with one short sentence confirming the chosen style, without file paths, and end it with ${composeLink('<theme>')}, substituting the chosen theme.`,
    imageBlock(samples),
  ].join('\n');
}
