// ============================================================================
// 「批准后补跑这一步」的展示层：把已脱敏的参数预览说成一句点名步骤的人话，
// 把补跑原始输出整理成默认可读的结果（原始输出只进「查看技术详情」折叠区）。
// 只用于展示，不参与执行；执行永远走宿主台账里的原始工具调用。
// ============================================================================

import type { UnattendedApprovalDenial } from '@shared/contract/cron';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import type { Translations } from '../../../i18n';
import { usableBashDescription } from '../../../utils/humanizeToolStep';

type Copy = Translations['cronDeniedReplay'];
type StepKind = 'list' | 'read' | 'search';

const STEP_SUMMARY_MAX_CHARS = 80;
const LISTING_MAX_NAMES = 20;
const TEXT_MAX_LINES = 40;

const COMMAND_KINDS: Record<string, StepKind> = {
  ls: 'list', dir: 'list', tree: 'list', find: 'list',
  cat: 'read', head: 'read', tail: 'read', less: 'read', more: 'read',
  grep: 'search', rg: 'search',
};
const BASH_TOOLS = new Set(['bash', 'process', 'terminal_write']);
const UNSAFE_NAME = /[$`*?{}<>|;&]/;
const SHELL_SYNTAX = /[\n|&;<>$`]|\s-{1,2}\w/;
// 整条命令里有串联、管道、重定向或命令替换时只给通用句：只点名第一段会让用户以为批准的只是那一段。
const COMPOUND_SHELL = /[\n|&;<>`·]|\$\(/;
const LONG_LISTING_LINE = /^[-dlcbps][-rwxsStT]{9}[@+.]?\s+\d+\s+\S+\s+\S+\s+[\d,]+\s+\S+\s+\S+\s+\S+\s+(.+)$/;
const LISTING_TOTAL_LINE = /^total\s+\d+$/i;

function clamp(text: string): string {
  return text.length <= STEP_SUMMARY_MAX_CHARS ? text : `${text.slice(0, STEP_SUMMARY_MAX_CHARS - 1)}…`;
}

function unquote(word: string): string {
  return word.replace(/^(['"])(.*)\1$/, '$2');
}

function baseName(path: string): string | undefined {
  const trimmed = unquote(path.trim()).replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '.' || trimmed === '~') return undefined;
  const name = trimmed.split(/[\\/]/).filter(Boolean).pop();
  return name && !UNSAFE_NAME.test(name) ? name : undefined;
}

function parseCommand(preview: string | undefined): { kind: StepKind; target?: string } | 'compound' | undefined {
  const command = preview?.trim();
  if (!command) return undefined;
  if (command.endsWith('…') || COMPOUND_SHELL.test(command)) return 'compound';
  const words = command.split(/\s+/).map(unquote);
  const kind = COMMAND_KINDS[(words[0] ?? '').replace(/^.*[\\/]/, '').toLowerCase()];
  if (!kind) return undefined;
  const positional = words.slice(1).filter((word) => !word.startsWith('-'));
  const targetWord = kind === 'search' ? positional[1] : positional[positional.length - 1];
  return { kind, target: targetWord ? baseName(targetWord) : undefined };
}

export function deniedStepKind(denial: UnattendedApprovalDenial | undefined): StepKind | undefined {
  if (!denial || !BASH_TOOLS.has(denial.tool.trim().toLowerCase())) return undefined;
  const parsed = parseCommand(denial.argsPreview);
  return parsed && parsed !== 'compound' ? parsed.kind : undefined;
}

/** 一句点名步骤的人话（≤80 字），不含命令行、绝对路径或工具内部名。 */
export function describeDeniedStep(
  denial: Pick<UnattendedApprovalDenial, 'tool' | 'argsPreview' | 'displayAction'>,
  copy: Copy,
  language: 'zh' | 'en',
  t: Translations,
): string {
  const label = toolUserLabel(denial.tool, language).trim();
  const preview = denial.argsPreview?.trim();
  if (BASH_TOOLS.has(denial.tool.trim().toLowerCase())) {
    if (denial.tool.trim().toLowerCase() === 'bash') {
      const desc = usableBashDescription('Bash', { description: denial.displayAction, command: preview }, t);
      if (desc) return clamp(desc);
    }
    const parsed = parseCommand(preview);
    if (parsed === 'compound') return clamp(copy.stepCompound);
    if (parsed?.kind === 'list') {
      return clamp(parsed.target ? copy.stepList.replace('{name}', parsed.target) : copy.stepListHere);
    }
    if (parsed?.kind === 'read' && parsed.target) return clamp(copy.stepRead.replace('{name}', parsed.target));
    if (parsed?.kind === 'search' && parsed.target) return clamp(copy.stepSearch.replace('{name}', parsed.target));
    return clamp(label);
  }
  if (preview && !SHELL_SYNTAX.test(preview) && !/\s/.test(preview)) {
    const name = baseName(preview);
    if (name) return clamp(copy.stepToolTarget.replace('{tool}', label).replace('{name}', name));
  }
  return clamp(label);
}

export function cleanReplayOutput(output: string | undefined): string {
  if (!output) return '';
  return output.replace(/^\[cwd:\s*[^\]]*\]\r?\n?/, '').trim();
}

type ReplayResultView =
  | { kind: 'listing'; names: string[]; hidden: number }
  | { kind: 'text'; text: string }
  | { kind: 'summary' }
  | { kind: 'empty' };

function listingNames(lines: string[]): string[] {
  const longNames = lines
    .map((line) => LONG_LISTING_LINE.exec(line)?.[1]?.replace(/\s+->\s+.*$/, ''))
    .filter((name): name is string => Boolean(name));
  const names = longNames.length > 0
    ? longNames
    : lines.filter((line) => !LISTING_TOTAL_LINE.test(line)).map((line) => baseName(line) ?? '');
  return names.filter((name) => name && name !== '.' && name !== '..');
}

/** 默认视图：列目录只给文件名，读文件给正文，其余只给一句完成说明；原始输出另行折叠。 */
export function presentReplayOutput(output: string | undefined, stepKind: StepKind | undefined): ReplayResultView {
  const raw = cleanReplayOutput(output);
  if (!raw) return { kind: 'empty' };
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const looksLikeLongListing = lines.some((line) => LONG_LISTING_LINE.test(line));
  if (stepKind === 'list' || looksLikeLongListing) {
    const names = listingNames(lines);
    return { kind: 'listing', names: names.slice(0, LISTING_MAX_NAMES), hidden: Math.max(0, names.length - LISTING_MAX_NAMES) };
  }
  if (stepKind === 'read') return { kind: 'text', text: raw.split(/\r?\n/).slice(0, TEXT_MAX_LINES).join('\n') };
  return { kind: 'summary' };
}
