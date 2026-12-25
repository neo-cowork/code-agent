import { describe, expect, it } from 'vitest';
import {
  normalizeActivityContextResponse,
  redactActivityEvidence,
} from '../../../src/renderer/services/activityContext';

describe('activityContext renderer service', () => {
  it('normalizes mixed ActivityContext sources for the screen memory preview', () => {
    const preview = normalizeActivityContextResponse({
      capturedAtMs: 1_713_456_000_000,
      recentContextSummary: '09:00-09:30 主要在 Cursor 处理 ScreenMemorySettings。',
      agentInjectionPreview: '<desktop-activity-context>继续处理屏幕记忆预览</desktop-activity-context>',
      sources: [
        { kind: 'background', summary: '桌面活动时间片' },
        { kind: 'manual_capture', summary: '用户手动刷新' },
        { kind: 'meeting_audio', summary: '会议转录摘要' },
        { kind: 'screenshot_analysis', summary: '截图语义摘要' },
      ],
      evidence: [
        '截图: /Users/linchen/.code-agent/native-desktop/screenshots/2026-04-26/collector_1713456000000.jpg',
        '窗口: Cursor',
      ],
    });

    expect(preview.status).toBe('ready');
    expect(preview.sources.map((source) => source.label)).toEqual([
      '自动后台',
      '手动采集',
      '会议音频',
      '截图分析',
    ]);
    expect(preview.recentContextSummary).toContain('ScreenMemorySettings');
    expect(preview.agentInjectionPreview).toContain('继续处理屏幕记忆预览');
    expect(preview.evidence.join('\n')).not.toContain('/Users/linchen');
    expect(preview.evidence.join('\n')).not.toContain('collector_1713456000000.jpg');
  });

  it('returns a stable empty preview for missing backend payloads', () => {
    const preview = normalizeActivityContextResponse(null);

    expect(preview.status).toBe('empty');
    expect(preview.recentContextSummary).toContain('暂无可用屏幕上下文');
    expect(preview.agentInjectionPreview).toContain('暂无内容会注入 agent');
    expect(preview.sources).toEqual([]);
  });

  it('redacts local paths and screenshot filenames from evidence summaries', () => {
    expect(redactActivityEvidence('file /Users/linchen/a/b/native_screenshot_123.jpg ready'))
      .toBe('file [local path hidden] ready');
    expect(redactActivityEvidence('collector_123456.png analyzed'))
      .toBe('[screenshot hidden] analyzed');
  });

  it('decides status from missing data rather than placeholder text across empty, partial, and full payloads in zh and en', () => {
    const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

    for (const lang of ['zh', 'en'] as const) {
      const nullRes = normalizeActivityContextResponse(null, undefined, lang);
      expect(nullRes.status).toBe('empty');

      const emptyObj = normalizeActivityContextResponse({}, undefined, lang);
      expect(emptyObj.status).toBe('empty');
      expect(emptyObj.sources).toHaveLength(1);
      expect(emptyObj.sources[0].kind).toBe('unknown');

      const partialRecent = normalizeActivityContextResponse(
        { recentContextSummary: 'Editing quarterly report', background: true },
        undefined,
        lang,
      );
      expect(partialRecent.status).toBe('ready');
      expect(partialRecent.recentContextSummary).toBe('Editing quarterly report');
      expect(partialRecent.agentInjectionPreview).toBe('Editing quarterly report');

      const partialInjection = normalizeActivityContextResponse(
        { agentInjectionPreview: '<ctx>only injection</ctx>', manualCapture: true },
        undefined,
        lang,
      );
      expect(partialInjection.status).toBe('ready');
      expect(partialInjection.agentInjectionPreview).toBe('<ctx>only injection</ctx>');

      const full = normalizeActivityContextResponse(
        {
          recentContextSummary: 'Reviewing slides',
          agentInjectionPreview: '<ctx>slides</ctx>',
          sources: [
            { kind: 'background', items: [{ title: 'Keynote' }] },
            { kind: 'meeting_audio', items: [{ title: 'Sync' }, { title: 'Follow-up' }] },
          ],
          screenshotAnalysis: true,
        },
        undefined,
        lang,
      );
      expect(full.status).toBe('ready');

      if (lang === 'en') {
        for (const preview of [nullRes, emptyObj, partialRecent, partialInjection, full]) {
          expect(preview.recentContextSummary).not.toMatch(CJK);
          expect(preview.agentInjectionPreview).not.toMatch(CJK);
          for (const s of preview.sources) {
            expect(s.label).not.toMatch(CJK);
            expect(s.summary).not.toMatch(CJK);
          }
        }
        expect(full.sources[0].summary).toBe('1 context item');
        expect(full.sources[1].summary).toBe('2 context items');
      } else {
        expect(nullRes.recentContextSummary).toBe('暂无可用屏幕上下文。');
        expect(nullRes.agentInjectionPreview).toBe('暂无内容会注入 agent。');
        expect(emptyObj.recentContextSummary).toBe('暂无可用屏幕上下文。');
        expect(emptyObj.agentInjectionPreview).toBe('后端尚未返回将注入 agent 的内容。');
        expect(emptyObj.sources[0]).toEqual({
          kind: 'unknown',
          label: '未知来源',
          summary: '后端尚未声明来源',
        });
        expect(full.sources[0].summary).toBe('1 条上下文');
        expect(full.sources[1].summary).toBe('2 条上下文');
      }
    }
  });
});
