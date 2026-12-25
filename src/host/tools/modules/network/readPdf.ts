// ============================================================================
// read_pdf (P0-6.3 Batch 8 — network: native ToolModule rewrite)
//
// 用户在模型设置里启用了 OpenRouter 的看图模型：用它解析 PDF（:free 优先，
// 免费模型走 OpenRouter 免费的 cloudflare-ai 解析器，避开按页收费的 mistral-ocr）。
// 没启用或视觉解析失败：本地 pdftotext 抽可选中文本；prompt 不生效。工具不自己挑付费模型。
// ============================================================================

import fs from 'fs/promises';
import path from 'path';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { z } from 'zod';
import { getConfigService } from '../../../services';
import { MODEL_API_ENDPOINTS } from '../../../../shared/constants';
import { createFileArtifact } from '../../artifacts/artifactMeta';
import { buildExpiredChatUploadResult, isChatUploadPath } from '../../file/pathUtils';
import { resolveInputPath } from '../../utils/resolveInputPath';
import { readPdfSchema as schema } from './readPdf.schema';
import { TOOL_DEPENDENCY_HINTS } from '../_helpers/dependencyHints';
import { extractSelectablePdfText } from './pdfTextExtract';
import { buildProviderInfoFromSettings, getEnabledProviderModels } from '../../../../shared/modelRuntime';
import type { ModelProviderSettings } from '../../../../shared/contract';

export { extractSelectablePdfText };

function isAbortLike(error: unknown, abortSignal: AbortSignal): boolean {
  if (abortSignal.aborted) return true;
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  const name = (error as { name?: string }).name;
  return code === 'ABORT_ERR' || code === 'ABORTED' || name === 'AbortError';
}

const VisionCompletionResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough()).optional().default([]),
}).passthrough();

/**
 * 从用户启用的 OpenRouter 模型里挑一个能看图的；:free 优先。没有就返回 null（走本地抽取）。
 * 只认模型菜单里打开的模型，避免读 PDF 时悄悄调用户没选过的付费模型。
 */
export function pickPdfVisionModel(providerConfig?: Partial<ModelProviderSettings>): string | null {
  if (!providerConfig?.enabled) return null;
  const vision = getEnabledProviderModels(
    buildProviderInfoFromSettings('openrouter', providerConfig),
    providerConfig,
  ).filter((model) => model.supportsVision);
  return (vision.find((model) => model.id.endsWith(':free')) ?? vision[0])?.id ?? null;
}

function getPdfVisionModel(): string | null {
  return pickPdfVisionModel(getConfigService().getSettings().models?.providers?.openrouter);
}

/**
 * 直接调用 OpenRouter API（需要本地 API Key）
 */
async function callDirectOpenRouter(apiKey: string, body: unknown, signal: AbortSignal): Promise<Response> {
  return fetch(`${MODEL_API_ENDPOINTS.openrouter}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://code-agent.app',
      'X-Title': 'Agent Neo',
    },
    body: JSON.stringify(body),
  });
}

/**
 * 调用视觉模型处理 PDF（需要本地 OpenRouter API Key + 已启用的看图模型）
 */
class OpenRouterHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

class EmptyVisionContentError extends Error {
  constructor() {
    super('No usable PDF content');
    this.name = 'EmptyVisionContentError';
  }
}

async function processWithVisionModel(
  filePath: string,
  prompt: string,
  model: string,
  ctx: ToolContext,
): Promise<{ content: string }> {
  const configService = getConfigService();
  const apiKey = configService.getApiKey('openrouter');
  if (!apiKey) {
    throw new Error(TOOL_DEPENDENCY_HINTS.readPdfOpenRouter);
  }

  // 读取 PDF 并转换为 base64
  const pdfData = await fs.readFile(filePath);
  const base64Pdf = pdfData.toString('base64');

  const requestBody = {
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          {
            type: 'file',
            file: {
              filename: path.basename(filePath),
              file_data: `data:application/pdf;base64,${base64Pdf}`,
            },
          },
        ],
      },
    ],
    max_tokens: 8192,
    // 不指定时，不支持原生读文件的模型会落到按页收费的 mistral-ocr
    ...(model.endsWith(':free')
      ? { plugins: [{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }] }
      : {}),
  };

  ctx.logger.info('[PDF解析] 使用 OpenRouter 视觉模型', { model });
  const directResponse = await callDirectOpenRouter(apiKey, requestBody, ctx.abortSignal);
  if (directResponse.ok) {
    const payload: unknown = await directResponse.json();
    const result = VisionCompletionResponseSchema.safeParse(payload);
    const content = result.success ? result.data.choices[0]?.message?.content : undefined;
    if (!content?.trim()) throw new EmptyVisionContentError();
    return { content };
  }
  // Release the response stream without reading or logging provider error details.
  await directResponse.body?.cancel().catch(() => undefined);
  throw new OpenRouterHttpError(directResponse.status);
}

export async function executeReadPdf(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const filePathArg = args.file_path;
  const prompt = (args.prompt as string | undefined) ||
    '请阅读并详细描述这个 PDF 文件的内容，包括所有文字、表格和图表。如果是代码或技术文档，请保留格式。';

  if (typeof filePathArg !== 'string' || filePathArg.length === 0) {
    return { ok: false, error: 'file_path is required and must be a string', code: 'INVALID_ARGS' };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: 'read_pdf' });

  const filePath = resolveInputPath(filePathArg, ctx.workingDir);

  try {
    await fs.access(filePath);

    if (!filePath.toLowerCase().endsWith('.pdf')) {
      return { ok: false, error: '文件不是 PDF 格式', code: 'INVALID_ARGS' };
    }

    const stats = await fs.stat(filePath);
    const fileSizeMB = (stats.size / (1024 * 1024)).toFixed(2);

    const apiKey = getConfigService().getApiKey('openrouter');
    const visionModel = apiKey ? getPdfVisionModel() : null;
    if (apiKey && visionModel) {
      onProgress?.({
        stage: 'running',
        detail: `正在使用视觉模型处理 PDF (${fileSizeMB} MB)...`,
      });
      let result: { content: string };
      try {
        result = await processWithVisionModel(filePath, prompt, visionModel, ctx);
      } catch (visionError) {
        if (isAbortLike(visionError, ctx.abortSignal) || (visionError as NodeJS.ErrnoException | null)?.code === 'ENOENT') throw visionError;
        await fs.access(filePath);
        onProgress?.({ stage: 'running', detail: `Reading selectable PDF text (${fileSizeMB} MB)...` });
        const cause = visionError instanceof OpenRouterHttpError
          ? { status: visionError.status }
          : { errorName: visionError instanceof Error ? visionError.name : 'Error' };
        let text: string;
        try {
          text = await extractSelectablePdfText(filePath, ctx.abortSignal, ctx.logger, false);
        } catch (localError) {
          if (isAbortLike(localError, ctx.abortSignal)) throw localError;
          await fs.access(filePath);
          const visionReason = cause.status ?? (visionError instanceof EmptyVisionContentError
            ? visionError.message
            : `request or response failed (${cause.errorName})`);
          const localReason = localError instanceof Error ? localError.message : String(localError);
          throw new Error(`PDF 解析失败: OpenRouter ${visionReason}; ${localReason}`, { cause: localError });
        }
        ctx.logger.warn('PDF vision failed; local text was used', { model: visionModel, ...cause });
        return finishPdfResult(filePath, fileSizeMB, 'text', text, ctx, onProgress, undefined, true);
      }
      if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };
      return finishPdfResult(filePath, fileSizeMB, 'vision', result.content, ctx, onProgress, visionModel);
    }

    onProgress?.({
      stage: 'running',
      detail: `没有启用 OpenRouter 看图模型，改用本地文本抽取 (${fileSizeMB} MB)...`,
    });
    const text = await extractSelectablePdfText(filePath, ctx.abortSignal, ctx.logger);
    return finishPdfResult(filePath, fileSizeMB, 'text', text, ctx, onProgress);
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error);
    const errCode = (error as NodeJS.ErrnoException | null)?.code;
    if (errCode === 'ENOENT') {
      if (isChatUploadPath(filePath)) return buildExpiredChatUploadResult(filePath);
      return { ok: false, error: `文件不存在: ${filePath}`, code: 'ENOENT' };
    }
    if (isAbortLike(error, ctx.abortSignal)) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }
    if (errCode === 'TIMEOUT') {
      return { ok: false, error: errMsg || 'pdftotext timed out', code: 'TIMEOUT' };
    }
    ctx.logger.error('PDF read failed', { error: errMsg });
    return { ok: false, error: errMsg || '读取 PDF 失败', code: 'NETWORK_ERROR' };
  }
}

async function finishPdfResult(
  filePath: string,
  fileSizeMB: string,
  method: 'vision' | 'text',
  content: string,
  ctx: ToolContext,
  onProgress?: ToolProgressFn,
  visionModel?: string,
  visionFailed = false,
): Promise<ToolResult<string>> {
  const methodLabel = method === 'vision' ? `视觉模型 (${visionModel})` : '本地文本抽取';
  // pdftotext ends every page with a form feed. Stating the count keeps the model from checking pages with shell tools.
  // Extraction only sees selectable text. Say so, name pages that have none (often scans), and never call it the whole document.
  const pages = method === 'text' ? content.split('\f') : [];
  const pageCount = Math.max(pages.length - 1, 0);
  const textlessPages = pages.slice(0, pageCount).flatMap((page, index) => (page.trim() ? [] : [index + 1]));
  const allPagesHaveText = pageCount > 0 && textlessPages.length === 0;
  let output = `📄 PDF 分析结果\n`;
  output += `文件: ${path.basename(filePath)} (${fileSizeMB} MB)\n`;
  if (pageCount > 0) output += `页数: ${pageCount}\n`;
  output += `处理方式: ${methodLabel}\n`;
  if (allPagesHaveText) {
    output += `说明: 以下是全部 ${pageCount} 页中可选中的所有文字，再次提取也不会多出内容，无需核对页数；图片（如扫描件）里的文字不在其中。\n`;
  } else if (textlessPages.length > 0) {
    output += `说明: 第 ${textlessPages.join('、')} 页没有可提取的文字（可能是扫描图片），以下文本不含这些页的内容。\n`;
  } else if (method === 'text') {
    output += `说明: 以下是从文档中提取的文本。\n`;
  }
  if (visionFailed) output += 'The vision model could not read this PDF; the text below was extracted locally.\n';
  output += `\n`;
  output += content;
  onProgress?.({ stage: 'completing', percent: 100 });
  return {
    ok: true,
    output,
    meta: {
      artifact: await createFileArtifact(filePath, schema.name, ctx, {
        kind: 'document',
        // The PDF it read is source material, not something this turn produced (same as read_xlsx).
        role: 'material',
        mimeType: 'application/pdf',
        preview: content.slice(0, 500),
        metadata: {
          processingMethod: method,
          fileSizeMB: parseFloat(fileSizeMB),
        },
      }),
      processingMethod: method,
      fileSizeMB: parseFloat(fileSizeMB),
      // The generated header above is for the model. The renderer rebuilds it in the UI language and keeps the text from here on.
      fileName: path.basename(filePath),
      ...(pageCount > 0 ? { pageCount } : {}),
      ...(method === 'text' ? { allPagesHaveText } : {}),
      ...(textlessPages.length > 0 ? { textlessPages } : {}),
      sourceTextOffset: output.length - content.length,
      ...(visionModel ? { visionModel } : {}),
    },
  };
}

class ReadPdfHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeReadPdf(args, ctx, canUseTool, onProgress);
  }
}

export const readPdfModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new ReadPdfHandler();
  },
};
