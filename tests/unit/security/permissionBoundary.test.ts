import { describe, expect, it } from 'vitest';
import {
  listAuthInventoryItems,
  listPermissionBoundaries,
  listPrivacyBoundaryIndexEntries,
  listVoiceTranscriptionPaths,
  getPermissionBoundary,
  PERMISSION_BOUNDARY_IDS,
  PERMISSION_BOUNDARY_REGISTRY,
  type PermissionBoundary,
} from '../../../src/shared/contract';

// 汉字 + 中文标点（CJK 符号与标点区、全角形式区），与 renderer 文案测试同一口径。
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

describe('permission and privacy boundary contracts', () => {
  it('keeps permission boundary ids unique and complete', () => {
    expect(new Set(PERMISSION_BOUNDARY_IDS).size).toBe(PERMISSION_BOUNDARY_IDS.length);

    for (const boundary of listPermissionBoundaries()) {
      expect(boundary.title).toBeTruthy();
      expect(boundary.trigger).toBeTruthy();
      expect(boundary.dataAccess.length).toBeGreaterThan(0);
      expect(boundary.storage).toBeTruthy();
      expect(boundary.cloud).toBeTruthy();
      expect(boundary.redaction).toBeTruthy();
      expect(boundary.revoke).toBeTruthy();
    }
  });

  it('requires sensitive boundaries to explain cloud, redaction and revoke behavior', () => {
    const sensitive = listPermissionBoundaries().filter((boundary) => boundary.sensitivity === 'high');
    expect(sensitive.length).toBeGreaterThan(0);

    for (const boundary of sensitive) {
      expect(boundary.cloud.length).toBeGreaterThan(8);
      expect(boundary.redaction.length).toBeGreaterThan(8);
      expect(boundary.revoke.length).toBeGreaterThan(8);
    }
  });

  it('renders connector external-write boundaries with the target connector in zh and en', () => {
    const zh = getPermissionBoundary('connector.external_write', {
      language: 'zh',
      connectorName: '腾讯会议',
    });
    const en = getPermissionBoundary('connector.external_write', {
      language: 'en',
      connectorName: 'Tencent Meeting',
    });

    expect(zh).toMatchObject({
      title: '写入你的腾讯会议',
      storage: expect.stringContaining('本机只保留调用回执'),
      redaction: expect.stringContaining('脱敏'),
    });
    expect(en).toMatchObject({
      title: 'Write to your Tencent Meeting',
      storage: expect.stringContaining('only the operation receipt stays locally'),
      redaction: expect.stringContaining('redacted'),
    });
  });

  it('fills the default connector name per language when the request names no system', () => {
    expect(getPermissionBoundary('connector.external_write')?.title).toBe('写入你的外部系统');
    expect(getPermissionBoundary('connector.external_write', { language: 'zh' })?.title).toBe('写入你的外部系统');
    expect(getPermissionBoundary('connector.external_write', { language: 'en' })?.title)
      .toBe('Write to your external system');
  });

  // 英文表按边界 id 收全，取英文不回落中文：漏写、留空或回落都会在这里红。
  describe('English copy for every permission boundary', () => {
    const boundaryTexts = (boundary: PermissionBoundary): string[] => [
      boundary.title,
      boundary.trigger,
      ...boundary.dataAccess,
      boundary.storage,
      boundary.cloud,
      boundary.redaction,
      boundary.revoke,
    ];

    it.each(PERMISSION_BOUNDARY_IDS)('%s is complete English with no Chinese left', (id) => {
      const zh = getPermissionBoundary(id);
      const en = getPermissionBoundary(id, { language: 'en' });
      expect(zh, id).toBeDefined();
      expect(en, id).toBeDefined();
      if (!zh || !en) return;

      const texts = boundaryTexts(en);
      expect(texts.filter((text) => typeof text !== 'string' || text.trim().length === 0), id).toEqual([]);
      expect(texts.filter((text) => CJK.test(text)), id).toEqual([]);
      expect(texts.filter((text) => text.includes('{connector}')), id).toEqual([]);
      expect(en.dataAccess, id).toHaveLength(zh.dataAccess.length);
      expect(en.id).toBe(id);
      expect(en.sensitivity).toBe(zh.sensitivity);
      // 中文一侧仍是中文原文，两张表没有串。
      expect(CJK.test(zh.title), id).toBe(true);
    });
  });

  it('covers the P0/P1 privacy index, voice paths and auth inventory', () => {
    expect(listPrivacyBoundaryIndexEntries().map((entry) => entry.id)).toEqual([
      'desktop',
      'voice',
      // 声纹单列一条不并进 voice：它是生物识别数据，合规重量与「你说过的话」不同一档
      'voiceprint',
      // 通话录音单列：它是长期留存的原始音频，与 voice（转写路径、音频只临时落盘）不同一档
      'call_recording',
      'channel',
      'mcp_plugin',
      'model_provider',
      'memory',
      'telemetry_diagnostic',
    ]);

    for (const entry of listPrivacyBoundaryIndexEntries()) {
      expect(entry.data.length).toBeGreaterThan(0);
      expect(entry.storage).toBeTruthy();
      expect(entry.cloud).toBeTruthy();
      expect(entry.actionTarget.tab).toBeTruthy();
      for (const boundaryId of entry.permissionBoundaryIds) {
        expect(PERMISSION_BOUNDARY_REGISTRY[boundaryId]).toBeTruthy();
      }
    }

    expect(listVoiceTranscriptionPaths()).toHaveLength(4);
    for (const path of listVoiceTranscriptionPaths()) {
      expect(path.providers.length).toBeGreaterThan(0);
      expect(path.cloud).toBeTruthy();
      expect(path.temporaryStorage).toBeTruthy();
      expect(path.cleanupPolicy).toBeTruthy();
      expect(path.logPolicy).toContain('不记录');
    }

    expect(listAuthInventoryItems()).toHaveLength(6);
    for (const item of listAuthInventoryItems()) {
      expect(item.storage).toBeTruthy();
      expect(item.display).toBeTruthy();
      expect(item.revoke).toBeTruthy();
      expect(item.diagnosticPolicy).toBeTruthy();
    }
  });
});
