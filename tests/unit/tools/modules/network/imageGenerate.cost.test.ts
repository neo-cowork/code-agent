import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ToolContext, CanUseToolFn, Logger } from '../../../../../src/host/protocol/tools';
import type { ToolArtifact } from '../../../../../src/shared/contract/artifactBlob';
import { DESIGN_IMAGE_MODELS } from '../../../../../src/shared/constants/pricing';
import { IMAGE_MULTI_REF } from '../../../../../src/shared/constants/visualModels';
import { GENERATION_TOOL_DEFAULT_MODELS } from '../../../../../src/shared/media/generationToolDefaults';

const service = vi.hoisted(() => ({
  determineImageEngine: vi.fn(() => 'cogview' as const),
  imageEngineIfConfigured: vi.fn((): 'cogview' | 'flux' | undefined => 'cogview'),
  generateImage: vi.fn(),
  generateImageFromReference: vi.fn(),
  generateImageFromReferences: vi.fn(),
  downloadImageAsBase64: vi.fn(),
  isImageUrl: vi.fn((data: string) => data.startsWith('http')),
}));

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn(() => ({ isAdmin: false })) }));
const config = vi.hoisted(() => ({ getApiKey: vi.fn(), onSettingsUpdated: vi.fn() }));
const db = vi.hoisted(() => ({
  getToolExecutionsBySession: vi.fn(() => [] as unknown[]),
  getToolExecutionsBySessionAndToolCallId: vi.fn((_sessionId: string, _toolCallId: string) => [] as unknown[]),
}));

vi.mock('../../../../../src/host/services/media/imageGenerationService', () => service);
vi.mock('../../../../../src/host/services/media/imageMultiRefService', () => ({
  generateImageFromReferences: service.generateImageFromReferences,
}));
vi.mock('../../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => auth,
}));
vi.mock('../../../../../src/host/services', () => ({
  getConfigService: () => config,
}));
vi.mock('../../../../../src/host/utils/safeShell', () => ({
  safeExecDetached: vi.fn(),
}));
vi.mock('../../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => db,
}));

import { executeImageGenerate } from '../../../../../src/host/plugins/builtin/imageCreation/imageGenerate';
import { computeImageGenerateFingerprint } from '../../../../../src/host/plugins/builtin/imageCreation/imageGenerateReuse';

function pngBytes(width = 720, height = 1280): Buffer {
  const buf = Buffer.alloc(64);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

const PNG_DATA_URL = `data:image/png;base64,${pngBytes().toString('base64')}`;
const SESSION_ID = 'cost-test-session';

function logger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function ctx(workspace: string, toolCallId = 'call-cost'): ToolContext {
  return {
    sessionId: SESSION_ID,
    workingDir: workspace,
    abortSignal: new AbortController().signal,
    logger: logger(),
    emit: vi.fn(),
    currentToolCallId: toolCallId,
  } as unknown as ToolContext;
}

const allow: CanUseToolFn = async () => ({ allow: true });

describe('image_generate cost persistence', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'image-generate-cost-'));
    service.determineImageEngine.mockReturnValue('cogview');
    service.imageEngineIfConfigured.mockReturnValue('cogview');
    service.generateImage.mockReset();
    service.generateImageFromReference.mockReset();
    service.generateImageFromReferences.mockReset();
    service.downloadImageAsBase64.mockReset();
    service.generateImage.mockResolvedValue({
      imageData: PNG_DATA_URL,
      actualModel: GENERATION_TOOL_DEFAULT_MODELS.image,
    });
    service.generateImageFromReference.mockResolvedValue({
      imageData: PNG_DATA_URL,
      actualModel: DESIGN_IMAGE_MODELS.edit,
    });
    service.generateImageFromReferences.mockResolvedValue({
      imageData: PNG_DATA_URL,
      actualModel: IMAGE_MULTI_REF.MODEL,
    });
    db.getToolExecutionsBySession.mockReset();
    db.getToolExecutionsBySession.mockReturnValue([]);
    db.getToolExecutionsBySessionAndToolCallId.mockReset();
    db.getToolExecutionsBySessionAndToolCallId.mockReturnValue([]);
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('records model and costCny 0.5 for three reference images', async () => {
    for (const name of ['a.png', 'b.png', 'c.png']) {
      fs.writeFileSync(path.join(workspace, name), pngBytes());
    }
    const result = await executeImageGenerate(
      { prompt: ['combine three references'], reference_images: ['a.png', 'b.png', 'c.png'] },
      ctx(workspace),
      allow,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const artifacts = result.meta?.artifacts as ToolArtifact[];
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.metadata?.model).toBe(IMAGE_MULTI_REF.MODEL);
    expect(artifacts[0]?.metadata?.costCny).toBe(0.5);
    expect(result.meta?.model).toBe(IMAGE_MULTI_REF.MODEL);
    expect(result.meta?.costCny).toBe(0.5);
  });

  it('records model and costCny 0.14 for a single reference image', async () => {
    fs.writeFileSync(path.join(workspace, 'ref.png'), pngBytes());
    const result = await executeImageGenerate(
      { prompt: ['edit one reference'], reference_images: ['ref.png'] },
      ctx(workspace),
      allow,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const artifacts = result.meta?.artifacts as ToolArtifact[];
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.metadata?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(artifacts[0]?.metadata?.costCny).toBe(0.14);
    expect(result.meta?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(result.meta?.costCny).toBe(0.14);
  });

  it('records 0.14 per artifact and sums meta.costCny for a batch of two prompts with one reference', async () => {
    fs.writeFileSync(path.join(workspace, 'ref.png'), pngBytes());
    const result = await executeImageGenerate(
      { prompt: ['first edit', 'second edit'], reference_images: ['ref.png'] },
      ctx(workspace),
      allow,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const artifacts = result.meta?.artifacts as ToolArtifact[];
    expect(artifacts).toHaveLength(2);
    expect(artifacts[0]?.metadata?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(artifacts[0]?.metadata?.costCny).toBe(0.14);
    expect(artifacts[1]?.metadata?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(artifacts[1]?.metadata?.costCny).toBe(0.14);
    expect(result.meta?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(result.meta?.costCny).toBeCloseTo(0.28);
  });

  it('records costCny 0 on a reused entry and counts only the newly generated image in meta.costCny', async () => {
    const refPath = path.join(workspace, 'ref.png');
    const existingPath = path.join(workspace, 'reused-1.png');
    fs.writeFileSync(refPath, pngBytes());
    fs.writeFileSync(existingPath, pngBytes());

    const fingerprint = computeImageGenerateFingerprint({
      prompts: ['reused prompt', 'fresh prompt'],
      referencePaths: [refPath],
      expandPrompt: false,
      aspectRatio: '1:1',
    });
    const ledgerDir = path.join(workspace, '.code-agent', 'artifacts', 'images');
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(path.join(ledgerDir, 'generation-ledger.json'), JSON.stringify({
      version: 1,
      entries: [{
        toolName: 'image_generate',
        fingerprint,
        sessionId: SESSION_ID,
        toolCallId: 'call-reuse',
        updatedAt: 1,
        saved: [{
          index: 1,
          absolutePath: existingPath,
          bytes: fs.statSync(existingPath).size,
          actualModel: DESIGN_IMAGE_MODELS.edit,
        }],
      }],
    }));

    const result = await executeImageGenerate(
      { prompt: ['reused prompt', 'fresh prompt'], reference_images: ['ref.png'] },
      ctx(workspace, 'call-reuse'),
      allow,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(service.generateImageFromReference).toHaveBeenCalledTimes(1);
    const artifacts = result.meta?.artifacts as ToolArtifact[];
    expect(artifacts).toHaveLength(2);
    expect(artifacts[0]?.metadata?.reused).toBe(true);
    expect(artifacts[0]?.metadata?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(artifacts[0]?.metadata?.costCny).toBe(0);
    expect(artifacts[1]?.metadata?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(artifacts[1]?.metadata?.costCny).toBe(0.14);
    expect(result.meta?.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(result.meta?.costCny).toBe(0.14);
  });
});
