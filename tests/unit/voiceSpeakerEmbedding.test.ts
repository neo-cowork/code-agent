// 前置缺失必须**出声**（2026-08-14 真机腿教训）：
// 首轮真机跑完，声纹链路一条日志都没有——打包态没有 onnxruntime-node（按需下载资产，
// 全新数据目录从没下过），createSpeakerEmbedder 静默返回 null，通话照常跑，
// 用户以为声纹在工作而日志里查不到任何痕迹。
// fail-open 说的是「行为不改变」，不是「失败不留痕」。这条钉住后者。
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
const prepareRuntimeAssetOnDemand = vi.hoisted(() => vi.fn(async () => undefined));
const resolveExistingResourceMock = vi.hoisted(() => vi.fn<(relativePath: string) => string | null>(() => null));
const axiosGet = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({
  bytes: Buffer.from(
    'campplus-voiceprint-onnx-fixture-0123456789abcdef-0123456789abcdef',
    'utf8',
  ),
}));

vi.mock('axios', () => ({
  default: { get: axiosGet },
  get: axiosGet,
}));
vi.mock('../../src/shared/constants/voice', async () => {
  const actual = await vi.importActual<typeof import('../../src/shared/constants/voice')>(
    '../../src/shared/constants/voice',
  );
  const nodeCrypto = await import('crypto');
  const nodeFs = await import('fs');
  const nodeOs = await import('os');
  const nodePath = await import('path');
  const fixtureDir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'voiceprint-fixture-'));
  const fixturePath = nodePath.join(fixtureDir, actual.VOICEPRINT_MODEL_FILE);
  nodeFs.writeFileSync(fixturePath, fixture.bytes);
  const diskBytes = nodeFs.readFileSync(fixturePath);
  const byteSize = diskBytes.byteLength;
  const sha256 = nodeCrypto.createHash('sha256').update(diskBytes).digest('hex');
  nodeFs.rmSync(fixtureDir, { recursive: true, force: true });
  return {
    ...actual,
    VOICEPRINT_MODEL_BYTE_SIZE: byteSize,
    VOICEPRINT_MODEL_SHA256: sha256,
  };
});
vi.mock('../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() }),
}));
// 运行时装载：默认造成「缺失」，个别用例再改成可用
const loadOrt = vi.hoisted(() => vi.fn<() => unknown>(() => null));
vi.mock('../../src/host/services/desktop/audioVadRuntime', () => ({
  loadOrtRuntimeForModule: () => ({ ort: loadOrt(), attempts: [{ path: '/fake', error: 'not found' }] }),
}));
vi.mock('../../src/host/runtime/runtimeAssetResolver', () => ({
  resolveExistingResource: resolveExistingResourceMock,
}));
vi.mock('../../src/host/services/cloud/updateService', () => ({
  isUpdateServiceInitialized: () => true,
  prepareRuntimeAssetOnDemand,
}));

import {
  createSpeakerEmbedder,
  getVoiceprintRuntimeStatus,
  prepareVoiceprintPrerequisites,
} from '../../src/host/services/voice/speakerEmbedding';
import { VOICEPRINT_MODEL_DIR, VOICEPRINT_MODEL_FILE } from '../../src/shared/constants/voice';

describe('speakerEmbedding 前置缺失的可观测性', () => {
  let dir: string;
  let prev: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    loadOrt.mockReturnValue(null);
    resolveExistingResourceMock.mockReturnValue(null);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voiceprint-embed-'));
    prev = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_DATA_DIR = dir;
  });

  afterEach(() => {
    if (prev === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function getModelPath(): string {
    return path.join(dir, VOICEPRINT_MODEL_DIR, VOICEPRINT_MODEL_FILE);
  }

  function writeModelBytes(content: Buffer): string {
    const modelFile = getModelPath();
    fs.mkdirSync(path.dirname(modelFile), { recursive: true });
    fs.writeFileSync(modelFile, content);
    return modelFile;
  }

  function installModel(): void {
    writeModelBytes(fixture.bytes);
  }

  it('模型缺失 → 返回 null 且 warn 出「模型未下载」，不是静默', async () => {
    expect(await createSpeakerEmbedder()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const [message, detail] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toContain('prerequisite missing');
    expect(detail.modelReady).toBe(false);
    expect(String(detail.hint)).toContain('下载声纹组件');
  });

  it('模型在但 ONNX 运行时缺失 → 返回 null 且 warn 指明是运行时（真机首轮的形态）', async () => {
    installModel();
    expect(await createSpeakerEmbedder()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const [, detail] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(detail.modelReady).toBe(true);
    expect(detail.runtimeReady).toBe(false);
    expect(String(detail.hint)).toContain('运行时');
  });

  it('两样齐备 → 不再报缺失（正例，证明上面的 warn 不是恒发）', async () => {
    installModel();
    loadOrt.mockReturnValue({
      InferenceSession: { create: () => Promise.resolve({ run: () => Promise.resolve({}) }) },
      Tensor: function Tensor() { /* stub */ },
    });
    await createSpeakerEmbedder();
    const prerequisiteWarns = warn.mock.calls.filter(([m]) => String(m).includes('prerequisite missing'));
    expect(prerequisiteWarns).toHaveLength(0);
  });

  it('状态查询如实分别报告两个前置（设置页据此决定显示下载还是不可用）', () => {
    expect(getVoiceprintRuntimeStatus()).toEqual({ modelReady: false, runtimeReady: false });
    installModel();
    expect(getVoiceprintRuntimeStatus()).toEqual({ modelReady: true, runtimeReady: false });
  });

  it('只在显式准备声纹时按需请求 onnxruntime-vad，缺失不阻断基础通话链', async () => {
    installModel();
    expect(prepareRuntimeAssetOnDemand).not.toHaveBeenCalled();

    await expect(prepareVoiceprintPrerequisites()).resolves.toEqual({
      modelReady: true,
      runtimeReady: false,
    });
    expect(prepareRuntimeAssetOnDemand).toHaveBeenCalledWith('onnxruntime-vad');
  });

  it('完整且体积+SHA256 匹配的模型文件 → modelReady: true，重复轮询命中内存缓存', () => {
    installModel();
    const modelFile = getModelPath();
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(true);
    // chmod 000 只改 ctime，不改 path/size/mtimeMs/ino：缓存命中无需再次 readFileSync
    fs.chmodSync(modelFile, 0o000);
    try {
      expect(getVoiceprintRuntimeStatus().modelReady).toBe(true);
    } finally {
      fs.chmodSync(modelFile, 0o644);
    }
  });

  it('截断文件（前半段）→ modelReady: false', () => {
    const half = fixture.bytes.subarray(0, Math.floor(fixture.bytes.length / 2));
    writeModelBytes(half);
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(false);
  });

  it('空文件（0 字节）→ modelReady: false', () => {
    writeModelBytes(Buffer.alloc(0));
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(false);
  });

  it('同尺寸错误内容文件（篡改件）→ modelReady: false', () => {
    const tampered = Buffer.alloc(fixture.bytes.length, 0x7a);
    writeModelBytes(tampered);
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(false);
  });

  it('随包资源回退路径同样走体积+SHA256 校验，损坏回退件不算就绪且不会被删', async () => {
    const bundledDir = path.join(dir, 'bundled-voiceprint');
    fs.mkdirSync(bundledDir, { recursive: true });
    const bundledFile = path.join(bundledDir, VOICEPRINT_MODEL_FILE);
    fs.writeFileSync(bundledFile, Buffer.alloc(fixture.bytes.length, 0x33));
    resolveExistingResourceMock.mockReturnValue(bundledFile);
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(false);

    axiosGet.mockResolvedValueOnce({ data: Uint8Array.from(fixture.bytes).buffer });
    const status = await prepareVoiceprintPrerequisites();
    expect(fs.existsSync(bundledFile)).toBe(true);
    expect(status.modelReady).toBe(true);
    expect(fs.readFileSync(getModelPath()).equals(fixture.bytes)).toBe(true);

    fs.rmSync(getModelPath(), { force: true });
    fs.writeFileSync(bundledFile, fixture.bytes);
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(true);
  });

  it('createSpeakerEmbedder 遇到损坏模型文件 → warn 写明模型文件校验失败（modelState 为 invalid，不是缺失）', async () => {
    expect(await createSpeakerEmbedder()).toBeNull();
    const [missingMessage, missingDetail] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(missingMessage).toBe('voiceprint disabled: prerequisite missing');
    expect(missingDetail.modelState).toBe('missing');
    expect(String(missingDetail.hint)).toContain('声纹模型未下载');

    warn.mockClear();
    const half = fixture.bytes.subarray(0, Math.floor(fixture.bytes.length / 2));
    writeModelBytes(half);
    expect(await createSpeakerEmbedder()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const [corruptMessage, corruptDetail] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(corruptMessage).toBe('voiceprint disabled: model file failed verification');
    expect(corruptMessage).not.toContain('missing');
    expect(corruptDetail.modelReady).toBe(false);
    expect(corruptDetail.modelState).toBe('invalid');
    expect(String(corruptDetail.reason)).toContain('size mismatch');
    expect(String(corruptDetail.hint)).toContain('failed size/SHA256 verification');
    expect(String(corruptDetail.hint)).not.toContain('未下载');

    warn.mockClear();
    writeModelBytes(Buffer.alloc(fixture.bytes.length, 0x55));
    expect(await createSpeakerEmbedder()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const [tamperedMessage, tamperedDetail] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(tamperedMessage).toBe('voiceprint disabled: model file failed verification');
    expect(tamperedDetail.modelState).toBe('invalid');
    expect(tamperedDetail.reason).toBe('sha256 mismatch');
  });

  it('prepareVoiceprintPrerequisites 遇到损坏模型文件 → 先删除损坏件再重新下载并落盘通过校验', async () => {
    const modelFile = writeModelBytes(fixture.bytes.subarray(0, Math.floor(fixture.bytes.length / 2)));

    let existedDuringDownload = true;
    axiosGet.mockImplementationOnce(async () => {
      existedDuringDownload = fs.existsSync(modelFile);
      return { data: Uint8Array.from(fixture.bytes).buffer };
    });

    const status = await prepareVoiceprintPrerequisites();
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(existedDuringDownload).toBe(false);
    expect(fs.readFileSync(modelFile).equals(fixture.bytes)).toBe(true);
    expect(status.modelReady).toBe(true);
    expect(getVoiceprintRuntimeStatus().modelReady).toBe(true);
  });
});
