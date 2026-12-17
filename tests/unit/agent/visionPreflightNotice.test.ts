import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import type { ModelMessage } from '../../../src/host/agent/loopTypes';
import { formatVisionPreflightNotice, formatVisionToolUnsupportedNotice } from '../../../src/shared/i18n/visionPreflight';
import { runVisionPreflightCandidates } from '../../../src/host/agent/runtime/contextAssembly/visionPreflight';
import { ZHIPU_VISION_MODEL } from '../../../src/shared/constants';

const { mockGetSettings, mockWarn } = vi.hoisted(() => ({
  mockGetSettings: vi.fn((): { ui?: { language?: unknown } } => ({ ui: { language: 'zh' } })),
  mockWarn: vi.fn(),
}));

// 只替换 UI 语言来源（readPreviewHealthLocale 经此读 ui.language）：用例按需切语言、缺字段或抛错。
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: mockGetSettings }),
}));

// addAndPersistMessage 的落库降级路径走 sessionManager（本文件 ctx 已注入 persistMessage spy，
// 正常到不了这一步；mock 掉避免拉起真实服务 barrel）。
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ addMessageToSession: vi.fn().mockResolvedValue(undefined) }),
}));

// 真实 logger 会写盘；捕获 warn 用于验证 configService 异常/缺失 ui.language 时的可区分日志。
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: mockWarn, error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: mockWarn, error: vi.fn(), debug: vi.fn() },
}));

// 主模型/识图候选故意带内部模型 id：断言的目标正是这些 id 不许漏进用户可见的补注。
function buildCtx(messages: unknown[] = []): ContextAssemblyCtx {
  return {
    runtime: { onEvent: vi.fn(),
      control: {},
      messages,
      sessionId: 'session-vision-notice',
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
      persistMessage: vi.fn().mockResolvedValue(undefined),
    },
    generateId: vi.fn(() => 'vision-notice-id'),
    recordContextEventsForMessage: vi.fn(),
  } as unknown as ContextAssemblyCtx;
}

const IMAGE_MESSAGE: ModelMessage = {
  role: 'user',
  content: [
    { type: 'text', text: '这张报销单总额是多少？' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
  ],
};

const IMAGE_ONLY_MESSAGE: ModelMessage = {
  role: 'user',
  content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
  ],
};

const MODEL_ID_LEAK = /glm-|mimo-|deepseek-|omni|flash/i;

function lastPersistedSystemMessage(ctx: ContextAssemblyCtx) {
  const messages = ctx.runtime.messages as unknown as Array<{ role: string; content: string; metadata?: unknown }>;
  return messages.filter((message) => message.role === 'system').at(-1);
}

describe('vision preflight notice copy', () => {
  beforeEach(() => {
    mockGetSettings.mockReset();
    mockGetSettings.mockReturnValue({ ui: { language: 'zh' } });
    mockWarn.mockClear();
  });

  it('returns the zh and en notice without model ids', () => {
    expect(formatVisionPreflightNotice('zh')).toBe('已先读取图片内容，再继续回答。');
    expect(formatVisionPreflightNotice('en')).toBe('Read the image first, then continued with your answer.');
  });

  it('returns the zh and en tool-unsupported notice without model ids', () => {
    expect(formatVisionToolUnsupportedNotice('zh')).toBe('识图模型不能调用工具，这次回答只用文字完成。');
    expect(formatVisionToolUnsupportedNotice('en')).toBe("The image-reading model can't use tools, so this reply will be text only.");
    expect(formatVisionToolUnsupportedNotice('zh')).not.toMatch(MODEL_ID_LEAK);
    expect(formatVisionToolUnsupportedNotice('en')).not.toMatch(MODEL_ID_LEAK);
  });

  it('persists a zh notice without model ids when UI and conversation are both zh', async () => {
    mockGetSettings.mockReturnValue({ ui: { language: 'zh' } });
    const ctx = buildCtx();

    const result = await runVisionPreflightCandidates(
      ctx,
      [IMAGE_MESSAGE],
      [{ provider: 'xiaomi', model: 'mimo-v2-omni', apiKey: 'key', maxTokens: 4096 }],
      '这张报销单总额是多少？',
      vi.fn().mockResolvedValue({ type: 'text', content: '报销单总额 1234 元。', finishReason: 'stop' }),
    );

    expect(result.succeeded).toBe(true);
    const notice = lastPersistedSystemMessage(ctx);
    expect(notice).toBeDefined();
    expect(notice!.content).toBe('已先读取图片内容，再继续回答。');
    expect(notice!.content).not.toMatch(MODEL_ID_LEAK);
    expect(notice).toHaveProperty('metadata.agentRecoveryNotice.kind', 'vision_preflight_used');
    expect(ctx.runtime.persistMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'system', content: notice!.content }),
    );
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it('persists an en notice without model ids when the UI language is en for both English and image-only turns', async () => {
    mockGetSettings.mockReturnValue({ ui: { language: 'en' } });
    const enCtx = buildCtx();

    const enResult = await runVisionPreflightCandidates(
      enCtx,
      [IMAGE_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      'What is the total on this expense report?',
      vi.fn().mockResolvedValue({ type: 'text', content: 'The total is 1234.', finishReason: 'stop' }),
    );

    expect(enResult.succeeded).toBe(true);
    const enNotice = lastPersistedSystemMessage(enCtx);
    expect(enNotice).toBeDefined();
    expect(enNotice!.content).toBe('Read the image first, then continued with your answer.');
    expect(enNotice!.content).not.toMatch(MODEL_ID_LEAK);
    expect(enNotice).toHaveProperty('metadata.agentRecoveryNotice.kind', 'vision_preflight_used');
    expect(enCtx.runtime.persistMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'system', content: enNotice!.content }),
    );

    // Image-only turn with converter-injected Chinese attachment hint still follows ui.language = 'en'.
    const imageOnlyCtx = buildCtx([{ role: 'user', content: '' }]);
    const imageOnlyResult = await runVisionPreflightCandidates(
      imageOnlyCtx,
      [IMAGE_ONLY_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      '🖼️ 用户上传了图片: dialog.png\n路径: /tmp/dialog.png\n如果当前模型不能直接看图，先调用 image_analyze 读取这个路径，再回答用户问题。',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Dialog error summary.', finishReason: 'stop' }),
    );

    expect(imageOnlyResult.succeeded).toBe(true);
    expect(lastPersistedSystemMessage(imageOnlyCtx)?.content).toBe('Read the image first, then continued with your answer.');
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it('matches an English conversation turn to en even when ui.language is zh and host attachment hint is Chinese', async () => {
    mockGetSettings.mockReturnValue({ ui: { language: 'zh' } });
    const ctx = buildCtx([{ role: 'user', content: 'What error code and recovery action are shown in this dialog screenshot?' }]);

    const result = await runVisionPreflightCandidates(
      ctx,
      [IMAGE_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      'What error code and recovery action are shown in this dialog screenshot? 🖼️ 用户上传了图片: dialog.png\n路径: /tmp/dialog.png\n如果当前模型不能直接看图，先调用 image_analyze 读取这个路径，再回答用户问题。image_analyze 是延迟加载的工具：只有工具列表里有 ToolSearch 时，才先调用 ToolSearch。',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Error code E-42, click Retry.', finishReason: 'stop' }),
    );

    expect(result.succeeded).toBe(true);
    const notice = lastPersistedSystemMessage(ctx);
    expect(notice?.content).toBe('Read the image first, then continued with your answer.');
    expect(notice).toHaveProperty('metadata.agentRecoveryNotice.kind', 'vision_preflight_used');
  });

  it('ignores Chinese host templates for Excel/PDF attachments placed before an image attachment', async () => {
    mockGetSettings.mockReturnValue({ ui: { language: 'en' } });
    const excelAndPdfBeforeImage =
      'Check total 📊 **Excel 文件: report.xlsx** (2 个工作表, 50 行数据)\n📍 路径: /tmp/report.xlsx\n\n⚠️ 以下是已解析的表格数据（CSV 格式），无需调用工具读取：\n\n```csv\n项目,金额\n差旅,1234\n``` 📄 **PDF 文档: invoice.pdf**\n\n报销说明 🖼️ 用户上传了图片: receipt.png\n路径: /tmp/receipt.png\n如果当前模型不能直接看图，先调用 image_analyze 读取这个路径，再回答用户问题。';

    // Even when runtime.messages is empty, stripping all host attachment templates preserves the short English prompt.
    const noHistoryCtx = buildCtx([]);
    const res1 = await runVisionPreflightCandidates(
      noHistoryCtx,
      [IMAGE_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      excelAndPdfBeforeImage,
      vi.fn().mockResolvedValue({ type: 'text', content: 'Total is 1234.', finishReason: 'stop' }),
    );
    expect(res1.succeeded).toBe(true);
    expect(lastPersistedSystemMessage(noHistoryCtx)?.content).toBe('Read the image first, then continued with your answer.');

    // Attachment-only turn (Excel + image, no user prose) under ui.language='en' falls back to en, not zh.
    const attachmentOnlyCtx = buildCtx([{ role: 'user', content: '' }]);
    const res2 = await runVisionPreflightCandidates(
      attachmentOnlyCtx,
      [IMAGE_ONLY_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      '📊 **Excel 文件: report.xlsx** (1 个工作表, 10 行数据)\n\n⚠️ 以下是已解析的表格数据（CSV 格式），无需调用工具读取： 🖼️ 用户上传了图片: chart.png',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Chart summary.', finishReason: 'stop' }),
    );
    expect(res2.succeeded).toBe(true);
    expect(lastPersistedSystemMessage(attachmentOnlyCtx)?.content).toBe('Read the image first, then continued with your answer.');
  });

  it('uses the latest non-meta user message language on an image-only follow-up turn when ui.language is zh', async () => {
    mockGetSettings.mockReturnValue({ ui: { language: 'zh' } });
    const ctx = buildCtx([
      { role: 'user', content: 'Please help me troubleshoot this error dialog.' },
      { role: 'assistant', content: 'Sure, please attach the screenshot.' },
      { role: 'user', content: '隐藏的中文系统上下文', isMeta: true },
      { role: 'user', content: '' },
    ]);

    const result = await runVisionPreflightCandidates(
      ctx,
      [IMAGE_ONLY_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      '',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Error details.', finishReason: 'stop' }),
    );

    expect(result.succeeded).toBe(true);
    expect(lastPersistedSystemMessage(ctx)?.content).toBe('Read the image first, then continued with your answer.');
  });

  it('logs a distinguishable config_read_failed warn when configService.getSettings throws and still matches conversation language', async () => {
    mockGetSettings.mockImplementation(() => {
      throw new Error('config store locked');
    });

    const enCtx = buildCtx();
    await runVisionPreflightCandidates(
      enCtx,
      [IMAGE_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      'What error code is shown in this screenshot?',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Error 503.', finishReason: 'stop' }),
    );
    expect(lastPersistedSystemMessage(enCtx)?.content).toBe('Read the image first, then continued with your answer.');
    expect(mockWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: 'config_read_failed', error: 'config store locked' }),
    );

    mockWarn.mockClear();
    const neutralCtx = buildCtx();
    await runVisionPreflightCandidates(
      neutralCtx,
      [IMAGE_ONLY_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      '',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Image summary.', finishReason: 'stop' }),
    );
    expect(lastPersistedSystemMessage(neutralCtx)?.content).toBe('已先读取图片内容，再继续回答。');
    expect(mockWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: 'config_read_failed', error: 'config store locked' }),
    );
  });

  it('logs missing_or_invalid_ui_language when ui.language is missing or invalid', async () => {
    mockGetSettings.mockReturnValue({ ui: { language: 'fr' } });
    const ctx = buildCtx();

    await runVisionPreflightCandidates(
      ctx,
      [IMAGE_ONLY_MESSAGE],
      [{ provider: 'zhipu', model: ZHIPU_VISION_MODEL, apiKey: 'key', maxTokens: 4096 }],
      '',
      vi.fn().mockResolvedValue({ type: 'text', content: 'Summary.', finishReason: 'stop' }),
    );

    expect(lastPersistedSystemMessage(ctx)?.content).toBe('已先读取图片内容，再继续回答。');
    expect(mockWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: 'missing_or_invalid_ui_language', language: 'fr' }),
    );
  });
});
