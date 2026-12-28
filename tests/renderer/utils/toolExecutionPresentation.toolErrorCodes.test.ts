// 工具错误码补登记（N-UX-HUMAN-LANGUAGE-CORPUS-AUDIT-FU1）：每个新 code 的 zh/en 人话文案。
import { describe, expect, it } from 'vitest';
import { humanizeToolError, humanizeToolFailureReason } from '../../../src/renderer/utils/toolExecutionPresentation';
import { toolErrorCodesZh, toolErrorCodesEn } from '../../../src/renderer/i18n/toolErrorCodes';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const NEW_CODES = [
  'NUMBERS_UNAVAILABLE',
  'NUMBERS_AUTOMATION_DENIED',
  'BINARY_FILE_NOT_TEXT',
  'CONNECTOR_FAILED',
  'NOT_INITIALIZED',
  'ARG_VALIDATION_FAILED',
  'STALE_FILE',
  'READ_DIGEST_MISMATCH',
  'READ_REQUIRED_AFTER_SEARCH',
  'ROLE_MATERIAL_UNAVAILABLE',
] as const;

const RAW = 'Cannot read .pdf file as text — binary content will be garbled. Use read_pdf tool instead.\nPath: /tmp/contract.pdf';

describe('newly registered tool error codes', () => {
  it.each(NEW_CODES)('%s has zh and en copy with no leftover placeholder or tool name', (code) => {
    for (const [t, bundle] of [[zh, toolErrorCodesZh], [en, toolErrorCodesEn]] as const) {
      const humanized = humanizeToolError(RAW, 'Read', t, { code });
      expect(humanized?.summary).toBe(bundle[code].summary);
      expect(humanized?.detail).toBe(bundle[code].detail);
      expect(humanized?.summary.length).toBeGreaterThan(0);
      expect(`${humanized?.summary}${humanized?.detail}`).not.toMatch(/[{}]|read_pdf|Read\b|undefined|rephras|换个说法/);
    }
  });

  it.each([
    ['Numbers automation requires macOS.', '需要在 macOS 上才能自动操作 Numbers。'],
    ['Numbers is not installed.', '这台 Mac 尚未安装 Numbers，请先安装。'],
  ])('localizes folded and expanded Numbers failures for %s', (reason, chinese) => {
    const metadata = { code: 'NUMBERS_UNAVAILABLE', reason };
    const call = {
      name: 'ExcelAutomate',
      result: { toolCallId: 'numbers', success: false, error: reason, output: reason, metadata },
    };
    for (const [t, expected] of [[zh, chinese], [en, reason]] as const) {
      expect(humanizeToolFailureReason(call, t)).toBe(expected);
      expect(humanizeToolError(reason, call.name, t, metadata)?.detail).toBe(expected);
    }
  });

  it('shows open Numbers names and the automation settings path in both languages', () => {
    for (const [t, path] of [[zh, '系统设置 > 隐私与安全性 > 自动化'], [en, 'System Settings > Privacy & Security > Automation']] as const) {
      expect(humanizeToolError('missing', 'ExcelAutomate', t, {
        code: 'NUMBERS_NO_OPEN_DOCUMENT', documents: '["Family"]',
      })?.detail).toContain('Family');
      const detail = (documents: string) => humanizeToolError('missing', 'ExcelAutomate', t, {
        code: 'NUMBERS_NO_OPEN_DOCUMENT', documents,
      })?.detail;
      expect(detail('["Family","Work"]')).toBe(t === zh
        ? '请先打开目标文稿并指定唯一的名称。当前打开的文稿：Family、Work'
        : 'Open the document and specify a unique name. Open documents: Family, Work');
      expect(detail('["$&"]')).toContain('$&');
      expect(detail('["a",42]')).toBeUndefined();
      expect(detail('invalid')).toBeUndefined();
      expect(detail('[]')).toBe(t === zh
        ? '当前没有打开的 Numbers 文稿。请先打开目标文稿。'
        : 'No Numbers documents are open. Open the document first.');
      expect(humanizeToolFailureReason({
        name: 'ExcelAutomate',
        result: { toolCallId: 'numbers', success: false, error: '-1743', metadata: { code: 'NUMBERS_AUTOMATION_DENIED' } },
      }, t)).toContain(path);
      expect(humanizeToolError('-1743', 'ExcelAutomate', t, { code: 'NUMBERS_AUTOMATION_DENIED' })?.detail).toContain(path);
    }
  });

  it('binary-file copy does not blame the user in zh', () => {
    const humanized = humanizeToolError(RAW, 'Read', zh, { code: 'BINARY_FILE_NOT_TEXT' });
    expect(humanized?.summary).toBe('这类文件不能当纯文本直接读取');
  });

  it('a failed notebook_edit with BINARY_FILE_NOT_TEXT resolves to the shared zh/en copy', () => {
    const raw = 'Cannot read .png file as text. This is an image, not text.\nPath: /tmp/analysis.ipynb';
    for (const [t, bundle] of [[zh, toolErrorCodesZh], [en, toolErrorCodesEn]] as const) {
      const humanized = humanizeToolError(raw, 'notebook_edit', t, { code: 'BINARY_FILE_NOT_TEXT' });
      expect(humanized?.summary).toBe(bundle.BINARY_FILE_NOT_TEXT.summary);
      expect(humanized?.detail).toBe(bundle.BINARY_FILE_NOT_TEXT.detail);
    }
  });
});
