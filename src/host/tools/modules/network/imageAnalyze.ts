// ============================================================================
// image_analyze (P1 Wave 4 D2c — network/media: native ToolModule)
//
// 把 legacy ImageAnalyzeTool 迁移到 native：单图分析 + 批量 glob 筛选两种
// 模式 + 视觉模型 fallback（智谱 > OpenRouter）。
//
// abort signal 走 race-and-abandon：每个 fetch 都有内置 AbortController 与
// outerSignal 联动；批量并行处理时每批前检查 abort。
// ============================================================================

import fsPromises from 'fs/promises';
import * as path from 'path';
import { glob } from 'glob';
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
import {
  getModelDisplayLabel,
  MODEL_API_ENDPOINTS,
  NETWORK_TOOL_TIMEOUTS,
  ROUTED_VISION_MAX_TOKENS,
  ZHIPU_VISION_MAX_TOKENS,
  ZHIPU_VISION_MODEL,
  VISION_DEFAULT_MODELS,
} from '../../../../shared/constants';
import { formatVisionPreflightFailedNotice, formatVisionPreflightNotice } from '../../../../shared/i18n/visionPreflight';
import { classifyAndLogVisionPreflightFailure, type VisionPreflightAttempt } from '../../../agent/runtime/contextAssembly/inferenceProviderFallback';
import { toNoticeItems } from '../../../agent/runtime/contextAssembly/visionPreflight';
import { resolveModelInfo } from '../../../model/modelInfo';
import { readPreviewHealthLocale } from '../../../agent/runtime/browser/previewHealthLocale';
import { ModelRouter } from '../../../model/modelRouter';
import { resolveZhipuVisionFallbackBaseUrl } from '../../../model/providers/providerResolution';
import { resolveSessionDefaultModelConfig } from '../../../services/core/sessionDefaults';
import type { ModelConfig } from '../../../../shared/contract/model';
import type { ModelMessage } from '../../../model/types';
import { createVirtualArtifact } from '../../artifacts/artifactMeta';
import { expandTilde, resolveInputPath } from '../../utils/resolveInputPath';
import { imageAnalyzeSchema as schema } from './imageAnalyze.schema';
import { flattenImageAlphaForVision } from '../../../services/media/visionImageAlpha';

const CONFIG = {
  OPENROUTER_MODEL: VISION_DEFAULT_MODELS.openrouter,
  ZHIPU_MODEL: ZHIPU_VISION_MODEL,
  ZHIPU_MAX_TOKENS: ZHIPU_VISION_MAX_TOKENS,
  MAX_PARALLEL: 10,
  TIMEOUT_MS: NETWORK_TOOL_TIMEOUTS.IMAGE_ANALYZE,
  SUPPORTED_FORMATS: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'],
  MAX_IMAGE_SIZE_MB: 20,
};

const MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

/** 一次工具调用内共享：换候选的提示，以及哪几家额度耗尽或端点连续拒访问。 */
interface VisionCall {
  notify: (message: string) => void;
  quotaExhausted: Map<string, VisionPreflightAttempt>;
  authBlocked: Map<string, VisionPreflightAttempt>;
  providerAuthErrors: Map<string, number>;
}

interface ImageAnalyzeParams {
  path?: string;
  prompt?: string;
  paths?: string[];
  filter?: string;
  detail?: 'low' | 'high';
}

interface AnalysisResult {
  path: string;
  success: boolean;
  content?: string;
  matched?: boolean;
  error?: string;
}

const VisionCompletionResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough()).optional().default([]),
}).passthrough();

async function fetchWithAbort(
  url: string,
  options: RequestInit,
  timeoutMs: number,
  outerSignal: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (outerSignal.aborted) controller.abort();
  else outerSignal.addEventListener('abort', onOuterAbort);
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
    outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

async function callDirectOpenRouter(
  apiKey: string,
  body: unknown,
  outerSignal: AbortSignal,
): Promise<Response> {
  return fetchWithAbort(
    `${MODEL_API_ENDPOINTS.openrouter}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://code-agent.app',
        'X-Title': 'Agent Neo',
      },
      body: JSON.stringify(body),
    },
    CONFIG.TIMEOUT_MS,
    outerSignal,
  );
}

async function callZhipuVision(
  apiKey: string,
  base64Image: string,
  mimeType: string,
  prompt: string,
  outerSignal: AbortSignal,
): Promise<string> {
  const requestBody = {
    model: CONFIG.ZHIPU_MODEL,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          {
            type: 'image_url',
            image_url: { url: `data:${mimeType};base64,${base64Image}` },
          },
        ],
      },
    ],
    max_tokens: CONFIG.ZHIPU_MAX_TOKENS,
  };

  const response = await fetchWithAbort(
    `${resolveZhipuVisionFallbackBaseUrl()}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(requestBody),
    },
    CONFIG.TIMEOUT_MS,
    outerSignal,
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`智谱视觉 API 错误: ${response.status} - ${error}`);
  }

  const payload: unknown = await response.json();
  const result = VisionCompletionResponseSchema.safeParse(payload);
  return result.success ? result.data.choices[0]?.message?.content || '' : '';
}

/**
 * 用「用户已配置 Key 的识图模型」分析图片（无硬编码）。
 * 候选顺序由 ModelRouter.getVisionPreflightCandidates 决定：用户选择优先，再按发布日期倒序。
 * 依次尝试，第一个成功返回；全失败返回 null，由调用方退回 zhipu/openrouter 兜底。
 */
async function analyzeViaConfiguredVisionModels(
  router: ModelRouter,
  candidates: ModelConfig[],
  base64Image: string,
  mimeType: string,
  prompt: string,
  outerSignal: AbortSignal,
  logger: ToolContext['logger'],
  call: VisionCall,
  failed: VisionPreflightAttempt[],
): Promise<string | null> {
  for (const cfg of candidates) {
    if (outerSignal.aborted) throw new Error('aborted');
    // 同一家的套餐额度是共用的：用完了就跳过它其余的套餐型号，批量看图时后面的图也不再白试。
    const exhausted = call.quotaExhausted.get(cfg.provider);
    if (exhausted && resolveModelInfo(cfg.provider, cfg.model)?.costType !== 'free') {
      if (!failed.includes(exhausted)) failed.push(exhausted);
      continue;
    }
    const authBlocked = call.authBlocked.get(cfg.provider);
    if (authBlocked) {
      if (!failed.includes(authBlocked)) failed.push(authBlocked);
      continue;
    }
    try {
      const messages: ModelMessage[] = [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64Image } },
          ],
        },
      ];
      const resp = await router.inference(
        messages,
        [],
        { ...cfg, adaptive: false, maxTokens: Math.min(cfg.maxTokens || ROUTED_VISION_MAX_TOKENS, ROUTED_VISION_MAX_TOKENS) },
        undefined,
        outerSignal,
        {
          disableProviderTransientRetry: true,
          requestTimeoutMs: CONFIG.TIMEOUT_MS,
        },
      );
      const content = (resp.content || '').trim();
      if (content) {
        logger.info(`[image_analyze] 使用 ${cfg.provider}/${cfg.model} 完成图片分析`);
        if (failed.length > 0) {
          call.notify(formatVisionPreflightNotice(readPreviewHealthLocale(), { failed: toNoticeItems(failed), usedName: getModelDisplayLabel(cfg.model) }));
        }
        return content;
      }
    } catch (error: unknown) {
      if (outerSignal.aborted) throw error;
      const attempt = classifyAndLogVisionPreflightFailure(cfg.provider, cfg.model, error);
      failed.push(attempt);
      if (attempt.category === 'quota') call.quotaExhausted.set(cfg.provider, attempt);
      if (attempt.category === 'auth') {
        const count = (call.providerAuthErrors.get(cfg.provider) ?? 0) + 1;
        call.providerAuthErrors.set(cfg.provider, count);
        if (count >= 2 || /\b401\b|invalid[_ ]api[_ ]key|unauthorized/i.test(attempt.detail)) {
          call.authBlocked.set(cfg.provider, attempt);
        }
      }
      logger.warn(`[image_analyze] 视觉模型 ${cfg.provider}/${cfg.model} 失败，尝试下一个`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return null;
}

async function analyzeImage(
  imagePath: string,
  prompt: string,
  detail: 'low' | 'high',
  outerSignal: AbortSignal,
  logger: ToolContext['logger'],
  router: ModelRouter,
  visionCandidates: ModelConfig[],
  call: VisionCall,
): Promise<string> {
  const imageData = await fsPromises.readFile(imagePath);
  const ext = path.extname(imagePath).toLowerCase();
  const { bytes, mimeType } = await flattenImageAlphaForVision(imageData, MIME_TYPES[ext] || 'image/jpeg');
  const base64Image = bytes.toString('base64');

  // 1. 优先用用户已配置的识图模型（MiMo / Claude 等），无硬编码
  const failed: VisionPreflightAttempt[] = [];
  const viaConfigured = await analyzeViaConfiguredVisionModels(
    router,
    visionCandidates,
    base64Image,
    mimeType,
    prompt,
    outerSignal,
    logger,
    call,
    failed,
  );
  if (viaConfigured) return viaConfigured;

  // 2. 兜底：zhipu GLM-4.6V → OpenRouter Gemini（仅当用户配了对应 Key）
  const configService = getConfigService();

  const zhipuApiKey = configService.getApiKey('zhipu');
  if (zhipuApiKey) {
    try {
      return await callZhipuVision(zhipuApiKey, base64Image, mimeType, prompt, outerSignal);
    } catch (error: unknown) {
      if (outerSignal.aborted) throw error;
      logger.warn('image_analyze zhipu vision failed, fallback', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const openrouterApiKey = configService.getApiKey('openrouter');
  if (openrouterApiKey) {
    const requestBody = {
      model: CONFIG.OPENROUTER_MODEL,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType};base64,${base64Image}`,
                detail,
              },
            },
          ],
        },
      ],
      max_tokens: 1024,
    };

    try {
      const directResponse = await callDirectOpenRouter(
        openrouterApiKey,
        requestBody,
        outerSignal,
      );
      if (directResponse.ok) {
        const payload: unknown = await directResponse.json();
        const result = VisionCompletionResponseSchema.safeParse(payload);
        return result.success ? result.data.choices[0]?.message?.content || '' : '';
      }
    } catch (error: unknown) {
      if (outerSignal.aborted) throw error;
      logger.warn('image_analyze openrouter failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 配了模型但都没成功：说清谁用完了额度、何时恢复，别说成「没有可用的视觉模型」。
  if (failed.length > 0) throw new Error(formatVisionPreflightFailedNotice(readPreviewHealthLocale(), toNoticeItems(failed)));

  throw new Error([
    'image_analyze 现在还不能运行：没有可用的视觉模型。',
    '普通文本模型 key 只能做推理；这个工具需要能接收图片输入的视觉模型。',
    '',
    '可以这样配置：',
    '- 在模型设置里配置任一支持视觉的 provider：小米 MiMo、Claude 视觉模型、智谱 GLM-V，或 OpenRouter 视觉模型。',
    '- 配好后重新运行 image_analyze。',
  ].join('\n'));
}

async function checkImageMatch(
  imagePath: string,
  filter: string,
  detail: 'low' | 'high',
  outerSignal: AbortSignal,
  logger: ToolContext['logger'],
  router: ModelRouter,
  visionCandidates: ModelConfig[],
  call: VisionCall,
): Promise<boolean> {
  const prompt = `判断这张图片是否符合以下条件：「${filter}」

请只回答 YES 或 NO，不要其他内容。`;
  const response = await analyzeImage(imagePath, prompt, detail, outerSignal, logger, router, visionCandidates, call);
  return response.trim().toUpperCase().includes('YES');
}

async function expandPaths(patterns: string[], workingDir: string): Promise<string[]> {
  const allPaths: string[] = [];
  for (const pattern of patterns) {
    if (!pattern.includes('*') && !pattern.includes('?')) {
      allPaths.push(resolveInputPath(pattern, workingDir));
      continue;
    }
    const matches = await glob(expandTilde(pattern), {
      cwd: workingDir,
      absolute: true,
      nodir: true,
    });
    allPaths.push(...matches);
  }
  return allPaths.filter((p) => CONFIG.SUPPORTED_FORMATS.includes(path.extname(p).toLowerCase()));
}

async function processInParallel<T>(
  items: T[],
  processor: (item: T) => Promise<AnalysisResult>,
  maxParallel: number,
  outerSignal: AbortSignal,
  onProgress?: (completed: number, total: number) => void,
): Promise<AnalysisResult[]> {
  const results: AnalysisResult[] = [];
  let completed = 0;
  for (let i = 0; i < items.length; i += maxParallel) {
    if (outerSignal.aborted) throw new Error('aborted');
    const batch = items.slice(i, i + maxParallel);
    const batchResults = await Promise.all(batch.map(processor));
    results.push(...batchResults);
    completed += batch.length;
    onProgress?.(completed, items.length);
  }
  return results;
}

// Track runs where no working vision model is available so repeat image_analyze calls
// in the same run fail fast before requesting another approval or wasting turn budget.
const visionUnavailableByRun = new Map<string, string>();
const MAX_TRACKED_VISION_UNAVAILABLE_RUNS = 128;

function imageAnalyzeRunKey(ctx: ToolContext): string | undefined {
  return ctx.runId ? `${ctx.sessionId || ''}::${ctx.runId}` : undefined;
}

function markRunVisionUnavailable(runKey: string | undefined, reason: string): void {
  if (!runKey) return;
  if (!visionUnavailableByRun.has(runKey) && visionUnavailableByRun.size >= MAX_TRACKED_VISION_UNAVAILABLE_RUNS) {
    const oldest = visionUnavailableByRun.keys().next().value;
    if (oldest !== undefined) visionUnavailableByRun.delete(oldest);
  }
  visionUnavailableByRun.set(runKey, reason);
}

export async function executeImageAnalyze(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const runKey = imageAnalyzeRunKey(ctx);
  const priorUnavailable = runKey ? visionUnavailableByRun.get(runKey) : undefined;
  if (priorUnavailable) {
    return {
      ok: false,
      code: 'VISION_UNAVAILABLE',
      error: `image_analyze is unavailable for the rest of this run (${priorUnavailable}). Do not retry image_analyze; proceed with deterministic checks or deliver the verified output.`,
    };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const params = args as unknown as ImageAnalyzeParams;
  const { path: singlePath, paths, filter } = params;
  const prompt = params.prompt || '描述这张图片的内容';
  const detail = params.detail || 'low';

  const startTime = Date.now();

  // 视觉模型候选（用户已配置 Key 的识图模型，用户选择优先，再按发布日期倒序），整次调用复用一份
  const router = new ModelRouter();
  const ctxModelConfig = ctx.modelConfig as ModelConfig | undefined;
  const visionBaseConfig: ModelConfig = ctxModelConfig?.provider
    ? ctxModelConfig
    : resolveSessionDefaultModelConfig({ maxTokens: 2048 });
  const visionCandidates = router.getVisionPreflightCandidates(visionBaseConfig);
  // 批量看图时每张都会走一遍候选，同一句「换了谁」只说一次。
  const notified = new Set<string>();
  const call: VisionCall = {
    quotaExhausted: new Map(),
    authBlocked: new Map(),
    providerAuthErrors: new Map(),
    notify: (message) => {
      if (notified.has(message)) return;
      notified.add(message);
      ctx.emit({ type: 'tool_output', tool: 'image_analyze', message } as never);
    },
  };

  try {
    if (singlePath) {
      const absPath = resolveInputPath(singlePath, ctx.workingDir);

      try {
        await fsPromises.access(absPath);
      } catch {
        return { ok: false, error: `文件不存在: ${absPath}`, code: 'FS_ERROR' };
      }

      const ext = path.extname(absPath).toLowerCase();
      if (!CONFIG.SUPPORTED_FORMATS.includes(ext)) {
        return {
          ok: false,
          error: `不支持的图片格式: ${ext}。支持: ${CONFIG.SUPPORTED_FORMATS.join(', ')}`,
          code: 'INVALID_ARGS',
        };
      }

      const stats = await fsPromises.stat(absPath);
      const sizeMB = stats.size / (1024 * 1024);
      if (sizeMB > CONFIG.MAX_IMAGE_SIZE_MB) {
        return {
          ok: false,
          error: `文件过大: ${sizeMB.toFixed(1)}MB，最大支持 ${CONFIG.MAX_IMAGE_SIZE_MB}MB`,
          code: 'INVALID_ARGS',
        };
      }

      ctx.emit({
        type: 'tool_output',
        tool: 'image_analyze',
        message: `🔍 正在分析图片: ${path.basename(absPath)}`,
      } as never);

      const content = await analyzeImage(absPath, prompt, detail, ctx.abortSignal, ctx.logger, router, visionCandidates, call);
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

      onProgress?.({ stage: 'completing', percent: 100 });

      return {
        ok: true,
        output: `📷 图片分析结果\n文件: ${path.basename(absPath)}\n耗时: ${elapsed}s\n\n${content}`,
        meta: {
          artifact: createVirtualArtifact({
            sourceTool: schema.name,
            kind: 'text',
            sessionId: ctx.sessionId,
            name: `Image analysis: ${path.basename(absPath)}`,
            mimeType: 'text/markdown',
            contentLength: content.length,
            preview: content.slice(0, 500),
            metadata: {
              imagePath: absPath,
              prompt,
              detail,
              mediaKind: 'image',
            },
          }),
          path: absPath,
          imagePath: absPath,
          prompt,
          detail,
          mediaKind: 'image',
          contentLength: content.length,
          truncated: false,
          elapsedSeconds: parseFloat(elapsed),
        },
      };
    }

    if (paths && filter) {
      const imagePaths = await expandPaths(paths, ctx.workingDir);
      if (imagePaths.length === 0) {
        return { ok: false, error: '未找到匹配的图片文件', code: 'FS_ERROR' };
      }

      ctx.emit({
        type: 'tool_output',
        tool: 'image_analyze',
        message: `🔍 开始筛选 ${imagePaths.length} 张图片，条件: "${filter}"`,
      } as never);

      const results = await processInParallel(
        imagePaths,
        async (imgPath) => {
          try {
            const matched = await checkImageMatch(
              imgPath,
              filter,
              detail,
              ctx.abortSignal,
              ctx.logger,
              router,
              visionCandidates,
              call,
            );
            return { path: imgPath, success: true, matched };
          } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.logger.warn('image_analyze single failed', { path: imgPath, error: message });
            return { path: imgPath, success: false, error: message };
          }
        },
        CONFIG.MAX_PARALLEL,
        ctx.abortSignal,
        (completed, total) => {
          ctx.emit({
            type: 'tool_output',
            tool: 'image_analyze',
            message: `⏳ 进度: ${completed}/${total}`,
          } as never);
        },
      );

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

      const matched = results.filter((r) => r.success && r.matched);
      const failed = results.filter((r) => !r.success);
      if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };
      // No completed checks means there is no evidence for a zero-match result.
      if (failed.length === imagePaths.length) {
        const sampleError = failed[0]?.error;
        if (sampleError && /没有可用的视觉模型|vision model/i.test(sampleError)) {
          markRunVisionUnavailable(runKey, 'no vision model configured');
        }
        return {
          ok: false,
          error: 'IMAGE_ANALYSIS_BATCH_FAILED',
          meta: {
            total: imagePaths.length,
            failed: failed.length,
            ...(sampleError ? { sampleError } : {}),
          },
        };
      }

      let output = `✅ 筛选完成：找到 ${matched.length} 张匹配的图片\n\n`;
      if (matched.length > 0) {
        output += `匹配文件：\n`;
        matched.forEach((r, i) => {
          output += `${i + 1}. ${r.path}\n`;
        });
      }
      output += `\n处理统计：${imagePaths.length} 张 / 耗时 ${elapsed}s`;
      if (failed.length > 0) {
        output += ` / ${failed.length} 张处理失败`;
      }

      onProgress?.({ stage: 'completing', percent: 100 });

      return {
        ok: true,
        output,
        meta: {
          artifact: createVirtualArtifact({
            sourceTool: schema.name,
            kind: 'text',
            sessionId: ctx.sessionId,
            name: `Image filter: ${filter.slice(0, 80)}`,
            mimeType: 'text/markdown',
            contentLength: output.length,
            preview: output.slice(0, 500),
            metadata: {
              filter,
              total: imagePaths.length,
              matched: matched.length,
              failed: failed.length,
              mediaKind: 'image',
            },
          }),
          total: imagePaths.length,
          matched: matched.length,
          failed: failed.length,
          filter,
          mediaKind: 'image',
          resultCount: matched.length,
          contentLength: output.length,
          truncated: false,
          matchedPaths: matched.map((r) => r.path),
          elapsedSeconds: parseFloat(elapsed),
        },
      };
    }

    return {
      ok: false,
      error: '参数错误：单图模式需要 path，批量模式需要 paths + filter',
      code: 'INVALID_ARGS',
    };
  } catch (error: unknown) {
    if (ctx.abortSignal.aborted) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'aborted') {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }
    const noVisionConfigured = /没有可用的视觉模型/.test(message);
    if (noVisionConfigured) {
      markRunVisionUnavailable(runKey, 'no vision model configured');
    } else if (
      visionCandidates.length > 0
      && call.quotaExhausted.size + call.authBlocked.size > 0
      && visionCandidates.every((c) => call.quotaExhausted.has(c.provider) || call.authBlocked.has(c.provider))
      && !getConfigService().getApiKey('zhipu')
      && !getConfigService().getApiKey('openrouter')
    ) {
      markRunVisionUnavailable(runKey, 'configured vision models blocked by auth or quota');
    }
    ctx.logger.warn('image_analyze failed', { error: message });
    const suffix = noVisionConfigured
      ? '\nDo not retry image_analyze in this run; proceed with deterministic checks or deliver the verified output.'
      : '';
    return { ok: false, error: `图片分析失败: ${message}${suffix}` };
  }
}

class ImageAnalyzeHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeImageAnalyze(args, ctx, canUseTool, onProgress);
  }
}

export const imageAnalyzeModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new ImageAnalyzeHandler();
  },
};
