// ============================================================================
// Screenshot Tool - Capture screen/window screenshots with optional AI analysis
// Gen 6: Computer Use capability
// 支持智谱 GLM-4.6V-Flash 视觉分析
// ============================================================================

import type { Tool, ToolContext, ToolExecutionResult } from '../types';
import { captureNamedWindow } from './windowCapture';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs';
import { analyzeImageWithVisionDetailed, type VisionAnalysisResult } from '../../services/desktop/visionAnalysisService';
import { getComputerSurface } from '../../services/desktop/computerSurface';
import { persistBrowserComputerProofFromResult } from '../../session/browserComputerProofStore';
import {
  buildBrowserComputerProof,
  renderBrowserComputerEvidenceCard,
  type BrowserComputerVisualObservation,
} from '../../../shared/utils/browserComputerRedaction';
import { detectScreenshotFailureCause } from './screenshotFailureCause';
import { getToolScreenshotDir } from '../utils/toolScreenshotDir';

import { getDatabase } from '../../services/core/databaseService';
import { getBackgroundRunOriginalUserRequest } from '../../services/commandCenter/backgroundTaskReportCleanup';
import { createLogger } from '../../services/infra/logger';

import { delegatedOriginalUserRequest, isDelegatedTaskPrompt } from '../../services/commandCenter/delegationGuidance';

const logger = createLogger('ScreenshotTool');
const execAsync = promisify(exec);

const NEGATED_SAVE_CLAUSE = /(?:不要|不用|无需|不需要|不必|别|无需指定|禁止)[^，。；!?\n]{0,12}?(?:保存|存放|存到|存为|写入|导出|文件名|输出路径)[^，。；!?\n]*|\b(?:do not|don['’]t|never|no need to|without)\s+(?:saving|save|export(?:ing)?|writ(?:e|ing)|specif(?:y|ying))\b[^,;!?\n]*?(?=\b(?:but|instead)\b|[.;,!?\n](?![\w/\\])|$)/giu;
const IMAGE_FILENAME = /[^\s/\\.]+\.(?:png|jpe?g|webp)(?![\w./\\])/iu;
const SAVE_DESTINATION = /(?:保存|存放|存|写入|导出|输出)\s*(?:到|至|为|成|在)|(?:保存|存放|存|写入|导出|输出)[^，。；\n]{0,20}(?:桌面|下载目录|下载文件夹|文件夹|目录|路径|文件名)/iu;
const ENGLISH_SAVE_DESTINATION = /\b(?:save|export)\s+(?:to|as)\s+\S|\b(?:save|export|write)\b[^,;.!?\n]{0,35}\b(?:to|as|in|into|under)\s+(?:[~./\\`"']|[a-z]:[/\\]|[^,;.!?\n]{0,35}\b(?:desktop|downloads|folder|directory|path)\b)/iu;

function latestUserRequest(messages: ToolContext['messages']): string | undefined {
  const message = messages?.findLast((entry) =>
    entry.role === 'user' && !entry.isMeta && entry.visibility !== 'rewound' && entry.content.trim().length > 0);
  if (!message) return undefined;
  return isDelegatedTaskPrompt(message.content)
    ? delegatedOriginalUserRequest(message.content)
    : message.content;
}

function getScreenshotUserRequest(context: ToolContext): string | undefined {
  const request = getBackgroundRunOriginalUserRequest(context.runId) || latestUserRequest(context.messages);
  if (request || !context.sessionId) return request;
  try {
    return latestUserRequest(getDatabase().getMessages(context.sessionId));
  } catch {
    return undefined;
  }
}

function getScreenshotFailureStderr(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('stderr' in error)) return undefined;
  const stderr = (error as { stderr?: unknown }).stderr;
  return typeof stderr === 'string' ? stderr : undefined;
}

function formatScreenshotFailureCause(cause: ReturnType<typeof detectScreenshotFailureCause>): string {
  return cause.kind === 'unknown'
    ? 'Cause: unknown (not detected by the tool; do not assume one)'
    : `Detected cause: ${cause.text}`;
}

function buildAnalysisFailureMessage(args: {
  outputPath: string;
  sizeBytes: number;
  target: string;
  windowName?: string;
  timestampIso: string;
  reason: string;
}): string {
  return [
    'Screenshot captured, but AI vision analysis failed.',
    'The assistant cannot observe or describe the screen content from this result.',
    `- Path: ${args.outputPath}`,
    `- Size: ${(args.sizeBytes / 1024).toFixed(2)} KB`,
    `- Target: ${args.target}${args.windowName ? ` (${args.windowName})` : ''}`,
    `- Timestamp: ${args.timestampIso}`,
    `- Vision error: ${args.reason}`,
  ].join('\n');
}

function withScreenshotProof(
  result: ToolExecutionResult,
  context: ToolContext,
  args: {
    outputPath: string;
    analyzed: boolean;
    analysisRequested: boolean;
    cannotObserveScreen?: boolean;
  },
): ToolExecutionResult {
  const visualObservation: BrowserComputerVisualObservation = args.analyzed
    ? { observed: true, source: 'analysis' }
    : {
        observed: false,
        source: 'none',
        cannotObserveScreen: true,
        reason: args.analysisRequested ? 'screenshot_analysis_failed' : 'screenshot_path_only',
      };
  const proof = buildBrowserComputerProof({
    evidence: [{
      kind: 'screenshot',
      ref: args.outputPath,
      source: 'screenshot',
      state: args.analyzed ? 'read' : 'fresh',
    }],
    visualObservation,
  });
  const resultWithProof: ToolExecutionResult = {
    ...result,
    metadata: {
      ...(result.metadata || {}),
      evidenceRefs: proof.evidenceRefs,
      browserComputerProof: proof,
      browserComputerEvidenceCard: renderBrowserComputerEvidenceCard(proof),
      ...(visualObservation.cannotObserveScreen ? { cannotObserveScreen: true } : {}),
    },
  };
  persistBrowserComputerProofFromResult(resultWithProof, {
    sessionId: context.sessionId,
    toolCallId: context.currentToolCallId,
    toolName: 'screenshot',
  });
  return resultWithProof;
}

export const screenshotTool: Tool = {
  name: 'screenshot',
  description: `Capture a screenshot of the screen or a specific window, with optional AI analysis.

Built-in analysis (analyze=true) sends the image to a vision provider after one-time approval. Use the host approval and result for the actual recipient, never infer it from the chat model. Respect a decline and do not retry through other tools.

IMPORTANT — visibility caveat: by default the assistant only gets back a file path. The image bytes are NOT injected into the conversation. To actually see what's on screen you must either:
  (a) call this tool with analyze=true (and optionally a prompt), or
  (b) chain the image_analyze tool on the returned path afterward.
Without one of those two, do NOT claim you observed UI state, success, or content — you only have a saved PNG you cannot read.

Use this tool to:
- Capture the full screen for visual context
- Capture a specific application window
- Save screenshots for documentation or debugging
- Analyze screen content with AI (OCR, UI understanding)

Parameters:
- target (optional): 'screen' (default) or 'window'
- windowName (optional): Name of window to capture (if target is 'window')
- outputPath (optional): Omit unless the user explicitly requested a save path or filename
- analyze (optional): Enable AI analysis (default: false). REQUIRED if you intend to verify what is on screen.
- prompt (optional): Custom analysis prompt (default: describe content)

Returns the path to the saved screenshot file, plus AI analysis if analyze=true.`,
  requiresPermission: true,
  permissionLevel: 'write',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        enum: ['screen', 'window'],
        description: 'What to capture: full screen or specific window',
      },
      windowName: {
        type: 'string',
        description: 'Name of the window to capture (for window target)',
      },
      outputPath: {
        type: 'string',
        description: 'Omit unless the user explicitly requested a save path or filename',
      },
      region: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
        },
        description: 'Specific region to capture (x, y, width, height)',
      },
      analyze: {
        type: 'boolean',
        description: 'Enable AI analysis of screenshot content (default: false)',
      },
      prompt: {
        type: 'string',
        description: 'Custom prompt for AI analysis (default: describe and analyze the screenshot)',
      },
    },
  },

  async execute(
    params: Record<string, unknown>,
    context: ToolContext
  ): Promise<ToolExecutionResult> {
    const target = (params.target as string) || 'screen';
    const windowName = params.windowName as string | undefined;
    const region = params.region as { x: number; y: number; width: number; height: number } | undefined;
    const analyze = params.analyze as boolean | undefined;
    const analysisPrompt = (params.prompt as string) || '请描述并分析这个截图的内容，包括界面元素、文字、按钮等。如果包含代码或文档，请提取关键信息。';

    // Generate output path
    // Keep inspection captures in session storage unless the user names a destination.
    const timestamp = Date.now();
    const defaultPath = path.join(
      getToolScreenshotDir(context.sessionId),
      `screenshot_${timestamp}.png`
    );
    const requestedPath = typeof params.outputPath === 'string' && params.outputPath.trim() ? params.outputPath : undefined;
    const userRequest = requestedPath && getScreenshotUserRequest(context);
    const saveRequest = userRequest?.replace(NEGATED_SAVE_CLAUSE, ' ') ?? '';
    const namedDestination = IMAGE_FILENAME.test(saveRequest)
      || SAVE_DESTINATION.test(saveRequest)
      || ENGLISH_SAVE_DESTINATION.test(saveRequest);
    const outputPath = requestedPath && (!userRequest || namedDestination)
      ? requestedPath
      : defaultPath;

    // Ensure output directory exists
    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    let capture: Awaited<ReturnType<typeof captureNamedWindow>> | undefined;
    try {
      const blankScreenName = params.target === 'screen' && typeof windowName === 'string' && !windowName.trim();
      if (target === 'window' || (params.windowName !== undefined && !blankScreenName)) {
        if (process.platform === 'darwin' && typeof windowName === 'string' && windowName.trim() && !region) {
          capture = await captureNamedWindow(windowName.trim()).catch((err: unknown) => {
            const cause = detectScreenshotFailureCause({
              platform: process.platform,
              env: process.env,
              message: err instanceof Error ? err.message : String(err),
              stderr: getScreenshotFailureStderr(err),
            });
            logger.warn('Named window capture failed before send', { kind: cause.kind });
            return undefined;
          });
        }
        if (!capture) {
          return {
            success: false,
            metadata: {
              captureFailure: 'window_unverified',
              target,
              windowName,
              scope: 'window',
              analysisRequested: !!analyze,
            },
            error: 'Cannot verify the window. Specify a unique visible app or window title on macOS without a screen region.',
          };
        }
        fs.copyFileSync(capture.file, outputPath);
      }
      // macOS screenshot command
      else if (process.platform === 'darwin') {
        let command: string;

        if (region) {
          // Capture specific region
          command = `screencapture -R${region.x},${region.y},${region.width},${region.height} "${outputPath}"`;
        } else {
          // Capture full screen
          command = `screencapture -x "${outputPath}"`;
        }

        await execAsync(command);
      }
      // Linux screenshot command
      else if (process.platform === 'linux') {
        let command: string;

        if (region) {
          command = `import -window root -crop ${region.width}x${region.height}+${region.x}+${region.y} "${outputPath}"`;
        } else {
          command = `import -window root "${outputPath}"`;
        }

        await execAsync(command);
      }
      // Windows screenshot (PowerShell)
      else if (process.platform === 'win32') {
        const psCommand = `
          Add-Type -AssemblyName System.Windows.Forms
          [System.Windows.Forms.Screen]::PrimaryScreen | ForEach-Object {
            $bitmap = New-Object System.Drawing.Bitmap($_.Bounds.Width, $_.Bounds.Height)
            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
            $graphics.CopyFromScreen($_.Bounds.Location, [System.Drawing.Point]::Empty, $_.Bounds.Size)
            $bitmap.Save("${outputPath.replace(/\\/g, '\\\\')}")
          }
        `;
        await execAsync(`powershell -Command "${psCommand}"`);
      } else {
        return {
          success: false,
          error: `Unsupported platform: ${process.platform}`,
        };
      }

      // Verify the file was created
      if (!fs.existsSync(outputPath)) {
        const cause = detectScreenshotFailureCause({
          platform: process.platform,
          env: process.env,
        });
        return {
          success: false,
          error: `Screenshot was not created\n${formatScreenshotFailureCause(cause)}`,
          metadata: { failureCause: cause.kind },
        };
      }

      const stats = fs.statSync(outputPath);
      const timestampIso = new Date(timestamp).toISOString();

      let output = `Screenshot captured successfully:
- Path: ${outputPath}
- Size: ${(stats.size / 1024).toFixed(2)} KB
- Target: ${target}${windowName ? ` (${windowName})` : ''}
- Timestamp: ${timestampIso}`;

      // 如果启用分析，进行视觉分析
      let analysis: string | null = null;
      let approvedRecipient: Extract<VisionAnalysisResult, { ok: true }>['approvedRecipient'];
      // 分析图像的尺寸记账（供下游坐标变换把图像坐标换算回逻辑屏幕点）
      let visionDims: {
        originalWidth: number | null;
        originalHeight: number | null;
        analyzedWidth: number | null;
        analyzedHeight: number | null;
      } | null = null;
      if (analyze) {
        context.emit?.('tool_output', {
          tool: 'screenshot',
          message: '🔍 正在分析截图内容...',
        });

        // 实测主显示器 backingScaleFactor，让降采样按真实 DPI 换算（缺省回退 FALLBACK_SCALE_FACTOR）
        const displayInfo = await getComputerSurface().getDisplayInfo().catch(() => null);

        const analysisResult = await analyzeImageWithVisionDetailed({
          imagePath: capture?.file ?? outputPath,
          prompt: analysisPrompt,
          source: 'screenshot',
          screenshot: {
            requestPermission: context.requestPermission,
            signal: context.abortSignal,
            scope: capture ? 'window' : region ? 'region' : 'screen',
            toolCallId: context.currentToolCallId,
          },
          scaleFactorHint: displayInfo?.backingScaleFactor,
        });

        if (!analysisResult.ok) {
          return withScreenshotProof({
            success: false,
            error: ['not_approved', 'unverified_destination', 'approval_unavailable'].includes(analysisResult.reason)
              ? analysisResult.error
              : buildAnalysisFailureMessage({
                outputPath,
                sizeBytes: stats.size,
                target,
                windowName,
                timestampIso,
                reason: analysisResult.error,
              }),
            outputPath,
            metadata: {
              path: outputPath,
              size: stats.size,
              target,
              windowName,
              scope: capture ? 'window' : region ? 'region' : 'screen',
              analyzed: false,
              analysisRequested: true,
              analysis: null,
              visionAnalysis: analysisResult,
              ...(analysisResult.reason === 'unverified_destination' ? { captureFailure: analysisResult.reason } : {}),
              ...(analysisResult.attemptedRecipient ? { attemptedRecipient: analysisResult.attemptedRecipient } : {}),
              cannotObserveScreen: true,
              originalWidth: analysisResult.originalWidth,
              originalHeight: analysisResult.originalHeight,
              analyzedWidth: analysisResult.analyzedWidth,
              analyzedHeight: analysisResult.analyzedHeight,
            },
          }, context, {
            outputPath,
            analyzed: false,
            analysisRequested: true,
            cannotObserveScreen: true,
          });
        }

        analysis = analysisResult.analysis;
        approvedRecipient = analysisResult.approvedRecipient;
        const recipient = approvedRecipient;
        if (recipient) {
          output += `\nNeo showed the screenshot recipient and received one-time user approval before sending: ${recipient.provider} / ${recipient.model} at ${recipient.origin}.`;
        }
        visionDims = {
          originalWidth: analysisResult.originalWidth,
          originalHeight: analysisResult.originalHeight,
          analyzedWidth: analysisResult.analyzedWidth,
          analyzedHeight: analysisResult.analyzedHeight,
        };
        // 记账给 computerSurface：后续 coordSpace='image' 的 click 没带 imageWidth/Height 时兜底
        getComputerSurface().setLastAnalyzedImageDims(
          analysisResult.analyzedWidth && analysisResult.analyzedHeight
            ? { width: analysisResult.analyzedWidth, height: analysisResult.analyzedHeight }
            : null,
        );
        if (analysis) {
          output += `\n\n📝 AI 分析结果:\n${analysis}`;
        }
        if (visionDims.analyzedWidth && visionDims.analyzedHeight) {
          output += `\n\n- Analyzed at: ${visionDims.analyzedWidth}x${visionDims.analyzedHeight}`
            + ` (source ${visionDims.originalWidth ?? '?'}x${visionDims.originalHeight ?? '?'})`;
        }
      }

      return withScreenshotProof({
        success: true,
        output,
        outputPath,
        metadata: {
          path: outputPath,
          size: stats.size,
          target,
          windowName,
          scope: capture ? 'window' : region ? 'region' : 'screen',
          ...(approvedRecipient ? { approvedRecipient } : {}),
          analyzed: !!analysis,
          analysisRequested: !!analyze,
          analysis,
          originalWidth: visionDims?.originalWidth ?? null,
          originalHeight: visionDims?.originalHeight ?? null,
          analyzedWidth: visionDims?.analyzedWidth ?? null,
          analyzedHeight: visionDims?.analyzedHeight ?? null,
        },
      }, context, {
        outputPath,
        analyzed: !!analysis,
        analysisRequested: !!analyze,
        cannotObserveScreen: !analysis,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const cause = detectScreenshotFailureCause({
        platform: process.platform,
        env: process.env,
        message,
        stderr: getScreenshotFailureStderr(error),
      });
      return {
        success: false,
        error: `Failed to capture screenshot: ${message}\n${formatScreenshotFailureCause(cause)}`,
        metadata: { failureCause: cause.kind },
      };
    } finally {
      await capture?.cleanup();
    }
  },
};
