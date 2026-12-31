// ============================================================================
// Source notes attachment — 内置技能读材料时，把要点接在原文后面
//
// 要点怎么算见 sourceReadingNotes.ts。这里只管三件事：这次读的是不是材料（不是本轮自己写出来的
// 成品）、同一轮还读过哪些材料、把结果接到 Read 的输出里。算不出来就原样返回，不影响读文件。
// ============================================================================

import { readFile, stat } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../../shared/contract';
import type { SkillToolBoundary } from '../../../shared/contract/agentSkill';
import { isBashToolName } from '../../tools/toolNames';
import { createLogger } from '../../services/infra/logger';
import { currentMessages } from './documentEvidenceBoundary';
import { buildSourceReadingNotes, exactDayNotes, type SourceNote, type SourceText } from './sourceReadingNotes';

const logger = createLogger('SourceReadingNotes');

const PROSE_EXTENSIONS = new Set(['.md', '.txt']);
const READ_NAMES = /^(?:Read|read_file)$/i;
const MUTATION_NAMES = /^(?:Write|write_file|Append|Edit|edit_file|MultiEdit)$/i;
const MAX_SOURCE_BYTES = 256 * 1024;
/** 文件时间和消息时间不是同一处记的，差一点点不算后来才写的。 */
const SAME_MOMENT_MS = 1000;

const HEADER = '按这份材料的原文逐句算出来的要点，写文件和回复时照着写。要点本身不要提，也不要抄进文件：';

function prosePath(call: ToolCall, cwd: string): string | undefined {
  const raw = call.arguments.file_path ?? call.arguments.path;
  return typeof raw === 'string' && PROSE_EXTENSIONS.has(extname(raw).toLowerCase()) ? resolve(cwd, raw) : undefined;
}

/**
 * since 是用户这一轮发话的时间，在那以后才有或才改过的文件是做出来的，不是材料：命令和子任务写的文件，
 * 工具记录里看不出来（zh/r48-ppt-1 把子任务写的提纲当成第二份材料，照抄周报的一页因此被退回重做）。
 */
async function readSource(path: string, since: number): Promise<SourceText | undefined> {
  try {
    const { size, mtimeMs, birthtimeMs } = await stat(path);
    if (size > MAX_SOURCE_BYTES || Math.max(mtimeMs, birthtimeMs) > since + SAME_MOMENT_MS) return undefined;
    return { name: basename(path), text: await readFile(path, 'utf8') };
  } catch {
    return undefined;
  }
}

/** 会写文件的内置技能才需要要点；其他来源的技能和普通聊天照旧。 */
function writesFromSources(boundary: SkillToolBoundary | undefined): boolean {
  return boundary?.source === 'builtin'
    && boundary.allowedTools.some((tool) => isBashToolName(tool) || MUTATION_NAMES.test(tool));
}

const startOf = (turn: readonly Message[]): number => (turn[0]?.role === 'user' ? turn[0].timestamp : Infinity);

interface TurnSource {
  path: string;
  /** 这份材料的读取结果已经给过模型 */
  shown: boolean;
  source: SourceText;
}

/** 本轮读过的文字材料。本轮自己写过的文件是成品，不算材料。 */
async function turnSources(messages: readonly Message[], cwd: string): Promise<{ written: ReadonlySet<string>; sources: TurnSource[] }> {
  const turn = currentMessages(messages);
  const calls = turn.flatMap((message) => message.toolCalls ?? []);
  const pathsOf = (pattern: RegExp) => calls.filter((call) => pattern.test(call.name))
    .flatMap((call) => { const path = prosePath(call, cwd); return path ? [{ id: call.id, path }] : []; });
  const written = new Set(pathsOf(MUTATION_NAMES).map((entry) => entry.path));
  const finished = new Set(turn.flatMap((message) => message.toolResults ?? [])
    .filter((entry) => entry.success).map((entry) => entry.toolCallId));
  const read = new Map<string, boolean>();
  for (const { id, path } of pathsOf(READ_NAMES)) {
    if (!written.has(path)) read.set(path, read.get(path) === true || finished.has(id));
  }
  const loaded = await Promise.all([...read].map(async ([path, shown]) => ({ path, shown, source: await readSource(path, startOf(turn)) })));
  return { written, sources: loaded.flatMap(({ source, ...entry }) => (source ? [{ ...entry, source }] : [])) };
}

/** 收尾核对用：本轮读过的材料里算得出来的全部要点。 */
export async function collectTurnSourceNotes(
  messages: readonly Message[], cwd: string, boundary: SkillToolBoundary | undefined,
): Promise<SourceNote[]> {
  if (!writesFromSources(boundary)) return [];
  const sources = (await turnSources(messages, cwd)).sources.map((entry) => entry.source);
  return sources.flatMap((source) => [...buildSourceReadingNotes(source, sources.filter((other) => other !== source)), ...exactDayNotes(source, sources)]);
}

export async function attachSourceReadingNotes(
  call: ToolCall,
  result: ToolResult,
  messages: readonly Message[],
  cwd: string,
  boundary: SkillToolBoundary | undefined,
): Promise<ToolResult> {
  if (!result.success || !READ_NAMES.test(call.name) || !writesFromSources(boundary)) return result;
  const target = prosePath(call, cwd);
  if (!target) return result;
  const { written, sources } = await turnSources(messages, cwd);
  const source = written.has(target) ? undefined : await readSource(target, startOf(currentMessages(messages)));
  if (!source) return result;

  const others = sources.filter((entry) => entry.path !== target);
  const notes = buildSourceReadingNotes(source, others.map((entry) => entry.source));
  // 先读完的那份当时还不知道有这一份：现在才看得出来的同名事项，跟着这一份补上。
  for (const { shown, source: earlier } of others) {
    if (!shown) continue;
    const before = new Set(buildSourceReadingNotes(earlier).map((note) => note.text));
    notes.push(...buildSourceReadingNotes(earlier, [source]).filter((note) => !before.has(note.text)));
  }
  if (notes.length === 0) return result;

  logger.info('[SourceReadingNotes] attached to read result', {
    skill: boundary?.skillName, source: source.name, notes: notes.map((note) => `${note.source}:${note.line} ${note.kind}`),
  });
  return { ...result, output: insertNotes(result.output ?? '', notes) };
}

/** 接在正文后面、来源标签前面：来源标签必须留在最后一行，界面和搜索靠它认出包装。 */
function insertNotes(output: string, notes: readonly SourceNote[]): string {
  const block = `\n\n<source-notes>\n${HEADER}\n${notes.map((note) => `- ${note.source}:${note.line} ${note.text}`).join('\n')}\n</source-notes>`;
  const tail = output.lastIndexOf('\n\n<document-evidence>');
  return tail < 0 ? output + block : output.slice(0, tail) + block + output.slice(tail);
}
