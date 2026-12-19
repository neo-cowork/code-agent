import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Message } from '../../../shared/contract';
import type { WorkspaceScope } from '../../../shared/contract/project';
import { PPT_STEP_JUDGE } from '../../../shared/constants';
import { quickTask } from '../../model/quickModel';
import type { Logger } from '../../protocol/tools';
import { detectTaskFeatures } from '../../prompts/systemReminders';
import { resolveWorkspacePath } from '../../runtime/workspaceScope';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../skills/builtinFrontendSlides';
import { buildPptStepPrompt, parsePptStep } from './pptStepPrompt';
import type { SessionCommandTask } from './sessionCommandCenter';

const themes = ['corporate', 'minimal', 'bold-editorial'] as const;
type Theme = typeof themes[number];
export type PptSampleJob =
  | { stage: 'preview'; directory: string }
  | { stage: 'compose'; directory: string; theme: Theme };

interface PptSampleTarget {
  title: string;
  plan: string;
  submissionKey: string;
}

function selectedTheme(history: Message[]): Theme | undefined {
  const call = history.flatMap(m => m.role === 'assistant' ? m.toolCalls ?? [] : []).findLast(c =>
    /^(ask_user_question|AskUserQuestion)$/.test(c.name) && themes.every(t => JSON.stringify(c.arguments).includes(t)));
  if (!call) return;
  const answer = history.flatMap(m => m.toolResults ?? []).find(r => r.toolCallId === call.id && r.success);
  const label = answer?.output?.match(/^User responses:\n\[[^\]]+\]: (.*)$/)?.[1]?.trim().toLowerCase();
  return themes.find(t => label === t || (label?.startsWith(t) && /^[\s(（—–:：·/|]/.test(label.slice(t.length))));
}

/** The latest PPT step of this chat was a completed preview, and the only user turn since it answered the style question. */
function answeredPreview(list: SessionCommandTask[], messages: Message[], sourceId: string) {
  const previous = list.findLast(t => t.options?.pptSample !== undefined);
  const preview = previous?.options?.pptSample;
  if (previous?.status !== 'completed' || preview?.stage !== 'preview') return;
  const start = messages.findIndex(m => m.id === previous.approvalQuoteMessageId);
  const end = messages.findIndex(m => m.id === sourceId);
  if (start < 0 || end <= start) return;
  const history = messages.slice(start + 1, end).filter(m => m.visibility !== 'rewound');
  if (history.some(m => m.role === 'user' && !m.isMeta)) return;
  const theme = selectedTheme(history);
  return theme && { directory: preview.directory, theme, request: messages[start].content };
}

/**
 * Which packaged step, if any, replaces this delegated plan. `running` means the same step of this request is
 * already open in another task, so the caller reuses it instead of starting the model's own plan.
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
): Promise<{ job: PptSampleJob } | { running: SessionCommandTask } | undefined> {
  const list = tasks();
  const earlier = answeredPreview(list, messages, sourceId);
  // Same PPT signal as the reminder that tells the foreground to delegate the samples.
  if (!earlier && !detectTaskFeatures(request).isPPTTask) return;
  const answer = await quickTask(
    buildPptStepPrompt({
      request, title: target.title, plan: target.plan, earlier: earlier && { request: earlier.request, choice: earlier.theme },
    }),
    PPT_STEP_JUDGE.MAX_TOKENS,
    AbortSignal.any([signal, AbortSignal.timeout(PPT_STEP_JUDGE.TIMEOUT_MS)]),
    { literalText: true },
  );
  const step = answer.success ? parsePptStep(answer.content, Boolean(earlier)) : undefined;
  if (!step) {
    logger.warn('PPT step judge gave no answer; keeping the delegated plan', {
      reason: answer.success ? 'unrecognized_answer' : answer.failureReason, answer: answer.content?.slice(0, 40),
    });
    return;
  }
  logger.info('PPT step judged', { step, provider: answer.provider, model: answer.model, composeChoice: earlier?.theme });
  let job: PptSampleJob;
  if (step === 'PREVIEW') {
    const suffix = createHash('sha256').update(sourceId).digest('hex').slice(0, 12);
    job = { stage: 'preview', directory: path.join(scope.primaryRoot, 'slides-' + suffix) };
  } else if (step === 'COMPOSE' && earlier) {
    // Naming another theme now overrides the answered question; leave that to the model's own plan.
    if (themes.some(t => t !== earlier.theme && request.toLowerCase().includes(t))) return;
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
  if (path.dirname(dir) !== scope.primaryRoot || /[<>\r\n]/.test(dir)) return;
  for (const candidate of [dir, path.join(dir, 'slides.json'), path.join(dir, 'theme-samples'),
    ...themes.map(t => samplePath(dir, t)), outputPath(dir)]) {
    if (resolveWorkspacePath(scope, candidate, 'read_write')?.canonicalPath !== candidate) return;
  }
  return { job };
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
      `On success return only [PPTX](<${outputPath(dir)}>).`].join('\n');
  }
  return [limits, 'Preview only. Do not compose the final deck.',
    `First use Write to prepare ${path.join(dir, 'slides.json')} for the full requested deck in the user language.`,
    'When facts or figures are missing, write a qualitative review using concrete evaluation criteria and proposed actions.',
    'Do not invent results, numbers, sources, examples or placeholders. State the limits of the supplied information once, in the cover footnote only.',
    'Content slides give criteria and actions only. They never mention missing data or later replacement, and no slide uses 待补, 待填写, 占位, 示例数据, TBD or placeholder.',
    'JSON array, sequential index from 1, layout "cover" first, then "content". Each slide has index, layout, title, subtitle, bullets (string array), footnote.',
    'Keep titles short and on one line. Put metrics in bullets. For content slides set subtitle and footnote to empty strings.',
    'Slide 2 must cover the first topic the user listed, not an overview or usage note, with a real content title and three short substantive bullets.',
    'After Write succeeds run exactly this Bash command once:',
    command('theme-samples.mjs'),
    'If available:false report preview unavailable with the three text style descriptions and stop. If available:true return only these three Markdown images, keeping angle brackets:', images(dir)].join('\n');
}

/** The foreground still holds its own drafted plan; tell it what the host dispatched instead. */
export function pptSampleReceipt(job: PptSampleJob): string {
  return job.stage === 'compose'
    ? `The host replaced the drafted plan with the packaged merge of this deck in the ${job.theme} theme.`
    : 'The host replaced the drafted plan with the packaged preview: slide 2 of this deck rendered once in each of the corporate, minimal and bold-editorial themes. Refer to the samples only by these theme names.';
}

export function pptSampleReport(task: SessionCommandTask): string {
  const job = task.options?.pptSample;
  if (!job || task.resultDisplayText !== undefined) return '';
  if (job.stage === 'compose') {
    return `\nIn the user's language, deliver the completed ${job.theme} deck in one or two sentences with its Markdown file link, keeping angle brackets.`
      + ' Do not mention folders, slides.json, image counts or English script output. Do not ask again.';
  }
  if (!themes.every(t => task.resultText?.includes(samplePath(job.directory, t)))) return '';
  return [
    '',
    'Show these three Markdown images verbatim in one assistant message BEFORE calling AskUserQuestion once for style (labels corporate, minimal, bold-editorial, recommended).',
    'Preserve angle brackets. Describe only the actual palette differences: blue accent on pale background for corporate, white with dark accent for minimal, dark with amber accent for bold-editorial.',
    'After the user answers, call no more tools. Reply with one short sentence confirming the chosen style, without file paths, and end it with [用 <theme> 合成整套 PPT](!send), substituting the chosen theme.',
    images(job.directory),
  ].join('\n');
}
