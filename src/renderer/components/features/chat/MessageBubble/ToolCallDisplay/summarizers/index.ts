// ============================================================================
// Tool Summarizers - Smart result summaries for different tool types
// ============================================================================

import { localizeToolUserMessage } from '../../../../../../utils/toolExecutionPresentation';
import type { ToolCall } from '@shared/contract';
import type { Language, Translations } from '../../../../../../i18n';
import { summarizeBash } from './bashSummarizer';
import { summarizeGrep } from './grepSummarizer';
import { summarizeGlob } from './globSummarizer';
import { summarizeRead } from './readSummarizer';
import { summarizeEdit, summarizeWrite } from './editSummarizer';
import { summarizeDefault } from './defaultSummarizer';
import { formatSessionTaskOutput } from '../../../../../../utils/sessionTaskPresentation';
import { summarizeBrowserComputerActionResult } from '../../../../../../utils/browserComputerActionPreview';
import { interpolate, interpolatePlural } from '../../../../../../i18n/interpolate';

function stripPairedEmphasis(text: string): string {
  // Mask code spans at their original offsets so only surrounding emphasis can match.
  const withoutCode = text.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gs, (code) => 'x'.repeat(code.length));
  let summary = '';
  let cursor = 0;
  for (const match of withoutCode.matchAll(/(\*\*|__)(?=\S)(.*?\S)\1/gs)) {
    const end = match.index + match[0].length;
    summary += text.slice(cursor, match.index) + text.slice(match.index + 2, end - 2);
    cursor = end;
  }
  return summary + text.slice(cursor);
}

/**
 * Generate a smart summary for a tool call result
 * Returns null if no summary is available
 */
export function summarizeTool(toolCall: ToolCall, t: Translations, locale?: Language): string | null {
  if (!toolCall.result) return null;

  const { name, result } = toolCall;
  if (result.success && typeof result.output === 'string') {
    const sessionTaskOutput = formatSessionTaskOutput(result.metadata, result.output, t);
    if (sessionTaskOutput !== result.output) return stripPairedEmphasis(sessionTaskOutput);
  }
  const browserComputerSummary = summarizeBrowserComputerActionResult(toolCall, locale);

  if (browserComputerSummary) {
    return browserComputerSummary;
  }

  // Error case: show first line of error message.
  // 校验类错误以模型面向的 <tool-args-validation-error> 标签行开头（toolArgsValidator
  // 的重试协议），裸标签不能怼给用户——取第一行真正的人话（2026-07-27 dogfood）。
  const displayError = result.userMessage === undefined ? result.error : localizeToolUserMessage(result.userMessage, t);
  if (!result.success && (result.userMessage !== undefined || displayError)) {
    const firstLine = (displayError ?? '')
      .split('\n')
      .find((line) => line.trim() && !/^<\/?[a-z][a-z-]*>$/i.test(line.trim())) ?? '';
    return firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : firstLine;
  }

  // Select summarizer based on tool type
  switch (name) {
    case 'Bash':
      return summarizeBash(toolCall, t);

    case 'Grep':
      return summarizeGrep(toolCall, t);

    case 'Glob':
      return summarizeGlob(toolCall, t);

    case 'Read':
    case 'read_pdf':
      return summarizeRead(toolCall, t);

    case 'Edit':
      return summarizeEdit(toolCall, t);

    case 'Write':
      return summarizeWrite(toolCall, t);

    case 'list_directory':
    case 'ListDirectory':
      return summarizeListDirectory(toolCall, t);

    case 'task':
      return summarizeTask(toolCall, t);

    case 'todo_write':
      return summarizeTodoWrite(toolCall, t);

    case 'mcp':
      return summarizeMcp(toolCall);

    case 'ppt_generate':
      return summarizePptGenerate(toolCall);

    case 'image_generate':
      return summarizeImageGenerate(toolCall);

    case 'video_generate':
      return summarizeVideoGenerate(toolCall);

    case 'WebSearch':
      return summarizeWebSearch(toolCall);

    case 'web_fetch':
      return summarizeWebFetch(toolCall, t);

    case 'AskUserQuestion':
      return summarizeAskUser(toolCall);

    default:
      return summarizeDefault(toolCall, t);
  }
}

// ============================================================================
// Additional Summarizers
// ============================================================================

function itemCountSummary(count: number, t: Translations): string {
  return interpolatePlural(t.toolResultSummary.itemCount, count);
}

function summarizeListDirectory(toolCall: ToolCall, t: Translations): string | null {
  const output = toolCall.result?.output;
  if (!output) return t.toolResultSummary.empty;

  if (Array.isArray(output)) {
    return itemCountSummary(output.length, t);
  }

  const entryCount = toolCall.result?.metadata?.entryCount;
  if (typeof entryCount === 'number') return itemCountSummary(entryCount, t);

  const lines = String(output)
    .trim()
    .split('\n')
    .filter((line) => line && !/^nextOffset:/.test(line) && !/^\(empty\b/.test(line));
  return itemCountSummary(lines.length, t);
}

function summarizeTask(toolCall: ToolCall, t: Translations): string | null {
  if (toolCall.result?.success) {
    return t.toolResultSummary.completed;
  }
  return null;
}

function summarizeTodoWrite(toolCall: ToolCall, t: Translations): string | null {
  const todos = toolCall.arguments?.todos as Array<{ status: string }> | undefined;
  if (todos && Array.isArray(todos)) {
    const completed = todos.filter((todo) => todo.status === 'completed').length;
    return interpolate(t.toolResultSummary.todoProgress, { done: completed, total: todos.length });
  }
  return t.toolResultSummary.updated;
}

function summarizeMcp(toolCall: ToolCall): string | null {
  if (toolCall.result?.success) {
    const output = toolCall.result.output;
    if (typeof output === 'string' && output.length < 60) {
      return output;
    }
    return 'Done';
  }
  return null;
}

function summarizePptGenerate(toolCall: ToolCall): string | null {
  const metadata = toolCall.result?.metadata;
  if (metadata) {
    const slidesCount = metadata.slidesCount as number | undefined;
    if (slidesCount) {
      return `${slidesCount} slides`;
    }
  }
  return 'Generated';
}

function summarizeImageGenerate(toolCall: ToolCall): string | null {
  const metadata = toolCall.result?.metadata;
  if (metadata) {
    // outputImagePaths = 批量输出列表；不读 imagePaths（那是 sessionMediaAssets 的输入素材字段）。
    const imagePaths = Array.isArray(metadata.outputImagePaths)
      ? metadata.outputImagePaths.filter((value): value is string => typeof value === 'string')
      : [];
    const imagePath = (metadata.imagePath as string | undefined) || imagePaths[0];
    if (imagePath) {
      const fileName = imagePath.split('/').pop() || 'image';
      return imagePaths.length > 1 ? `${fileName} +${imagePaths.length - 1} more` : fileName;
    }
    const artifactPaths = Array.isArray(metadata.artifacts)
      ? metadata.artifacts
        .map((artifact) => artifact && typeof artifact === 'object' && 'path' in artifact
          ? (artifact as { path?: unknown }).path
          : undefined)
        .filter((value): value is string => typeof value === 'string')
      : [];
    if (artifactPaths.length > 0) {
      const fileName = artifactPaths[0].split('/').pop() || 'image';
      return artifactPaths.length > 1 ? `${fileName} +${artifactPaths.length - 1} more` : fileName;
    }
    if (metadata.imageBase64) {
      return 'Base64 image';
    }
  }
  return 'Generated';
}

function summarizeVideoGenerate(toolCall: ToolCall): string | null {
  const metadata = toolCall.result?.metadata;
  if (metadata) {
    const duration = metadata.duration as number | undefined;
    const aspectRatio = metadata.aspectRatio as string | undefined;
    const videoPath = metadata.videoPath as string | undefined;

    if (videoPath) {
      const fileName = videoPath.split('/').pop() || 'video.mp4';
      return fileName;
    }

    const parts: string[] = [];
    if (duration) parts.push(`${duration}s`);
    if (aspectRatio) parts.push(aspectRatio);

    if (parts.length > 0) {
      return `视频生成完成 (${parts.join(', ')})`;
    }
  }
  return '视频生成完成';
}

function summarizeWebSearch(toolCall: ToolCall): string | null {
  const output = toolCall.result?.output;
  if (!output) return null;

  const str = String(output);

  // Count results (lines that look like search results)
  const lines = str.split('\n').filter(Boolean);
  const resultCount = lines.filter(l => /^\d+\.\s/.test(l) || /^-\s/.test(l) || /^\[/.test(l)).length || lines.length;

  // Parse "Sources: perplexity, exa, tavily, brave" line
  const sourcesMatch = str.match(/Sources:\s*([^|\n]+)/i);
  let summary = `${resultCount} results`;
  if (sourcesMatch) {
    const sources = sourcesMatch[1].trim().replace(/,\s*$/, '');
    summary += ` · via ${sources}`;
  }

  return summary;
}

function summarizeWebFetch(toolCall: ToolCall, t: Translations): string | null {
  const output = toolCall.result?.output;
  if (!output) return null;

  const str = String(output);
  const lines = str.split('\n').length;
  const chars = str.length;

  if (chars > 5000) {
    return `~${Math.round(chars / 1024)}KB`;
  }
  return interpolatePlural(t.toolResultSummary.lineCount, lines);
}

function summarizeAskUser(toolCall: ToolCall): string | null {
  const output = toolCall.result?.output;
  if (output) {
    const answer = String(output);
    if (answer.length <= 40) {
      return answer;
    }
    return answer.slice(0, 37) + '...';
  }
  return 'Answered';
}
