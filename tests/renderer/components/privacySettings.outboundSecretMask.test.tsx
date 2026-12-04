// ============================================================================
// PrivacySettings 出云密钥掩码开关（N-PROMPT-SECRET-MASK ⑥）
// 默认关；切换只写 privacy.outboundSecretMask（不动同段其他 privacy 键）。
// ============================================================================
// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const invokeDomain = vi.hoisted(() => vi.fn());
const i18nState = vi.hoisted(() => ({ lang: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode: () => false }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: i18nState.lang === 'en' ? en : zh, language: i18nState.lang }) }));
vi.mock('../../../src/renderer/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { isAdmin: boolean } }) => unknown) => selector({ user: { isAdmin: true } }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain, on: vi.fn() },
}));

import PrivacySettings from '../../../src/renderer/components/features/settings/tabs/PrivacySettings';

function mockIpc(settings: Record<string, unknown>, records: unknown[] = []): void {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  invokeDomain.mockImplementation((domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(settings);
    if (domain === IPC_DOMAINS.SETTINGS && action === 'set') return Promise.resolve(undefined);
    if (domain === IPC_DOMAINS.SETTINGS && action === 'getOutboundMaskRecords') return Promise.resolve(records);
    if (domain === IPC_DOMAINS.PII && action === 'setup:status') {
      return Promise.resolve({ state: 'idle', startedAt: null, error: null, logTail: [] });
    }
    if (domain === IPC_DOMAINS.PII && action === 'setup:isReady') {
      return Promise.resolve({ ready: false, envFile: { exists: false, hasPiiKeys: false }, pythonPath: null, modelOnnx: null });
    }
    throw new Error(`Unexpected call ${domain}:${action}`);
  });
}

describe('PrivacySettings 出云密钥掩码开关', () => {
  beforeEach(() => {
    invokeDomain.mockReset();
    i18nState.lang = 'zh';
  });

  afterEach(() => {
    cleanup();
  });

  it('默认关；标题与说明按 i18n 渲染', async () => {
    mockIpc({});
    render(<PrivacySettings />);

    const box = await screen.findByTestId('privacy-outbound-secret-mask-toggle') as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(false));
    expect(screen.getByText(zh.settings.privacy.outboundMask.title)).toBeTruthy();
    expect(screen.getByText(zh.settings.privacy.outboundMask.label)).toBeTruthy();
  });

  it('打开后写 privacy.outboundSecretMask=true，保留同段已有键', async () => {
    mockIpc({ privacy: { postLaunchScoring: 'auto', posthogEnabled: false } });
    render(<PrivacySettings />);

    const box = await screen.findByTestId('privacy-outbound-secret-mask-toggle');
    await waitFor(() => expect((box as HTMLInputElement).checked).toBe(false));
    fireEvent.click(box);

    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'set',
        { privacy: { postLaunchScoring: 'auto', posthogEnabled: false, outboundSecretMask: true } },
      );
    });
    await waitFor(() => expect((screen.getByTestId('privacy-outbound-secret-mask-toggle') as HTMLInputElement).checked).toBe(true));
  });

  it('保存失败时回退到磁盘值（不显示假生效）', async () => {
    mockIpc({});
    invokeDomain.mockImplementation((domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve({});
      if (domain === IPC_DOMAINS.SETTINGS && action === 'set') return Promise.reject(new Error('disk full'));
      if (domain === IPC_DOMAINS.SETTINGS && action === 'getOutboundMaskRecords') return Promise.resolve([]);
      if (domain === IPC_DOMAINS.PII && action === 'setup:status') {
        return Promise.resolve({ state: 'idle', startedAt: null, error: null, logTail: [] });
      }
      if (domain === IPC_DOMAINS.PII && action === 'setup:isReady') {
        return Promise.resolve({ ready: false, envFile: { exists: false, hasPiiKeys: false }, pythonPath: null, modelOnnx: null });
      }
      throw new Error(`Unexpected call ${domain}:${action}`);
    });
    render(<PrivacySettings />);

    const box = await screen.findByTestId('privacy-outbound-secret-mask-toggle');
    await waitFor(() => expect((box as HTMLInputElement).checked).toBe(false));
    fireEvent.click(box);

    await waitFor(() => expect((screen.getByTestId('privacy-outbound-secret-mask-toggle') as HTMLInputElement).checked).toBe(false));
  });

  describe('替换回执的种类显示人话', () => {
    const INTERNAL_ID = /\b[A-Z]+_[A-Z_]+\b/;
    const record = (kinds: string[]) => [{
      timestamp: 1_700_000_000_000,
      provider: 'xiaomi',
      model: 'mimo',
      replacements: kinds.map((kind, index) => ({ kind, placeholder: `[MASKED_${index}]` })),
    }];

    async function openReceipt(kinds: string[]): Promise<{ summary: string; rows: string }> {
      mockIpc({ privacy: { outboundSecretMask: true } }, record(kinds));
      render(<PrivacySettings />);
      const summary = await screen.findByTestId('privacy-outbound-mask-receipt-summary');
      fireEvent.click(screen.getByTestId('privacy-outbound-mask-receipt-toggle'));
      const rows = await screen.findByTestId('privacy-outbound-mask-receipt-rows');
      return { summary: summary.textContent ?? '', rows: rows.textContent ?? '' };
    }

    it('中文：BEARER_TOKEN / CARD_NUMBER / EMAIL 显示为登录令牌 / 银行卡号 / 邮箱', async () => {
      const { summary, rows } = await openReceipt(['BEARER_TOKEN', 'CARD_NUMBER', 'EMAIL']);
      expect(summary).toContain('登录令牌 1');
      expect(summary).toContain('银行卡号 1');
      expect(summary).toContain('邮箱 1');
      expect(rows).toContain('登录令牌');
      expect(rows).toContain('银行卡号');
      expect(rows).toContain('邮箱');
      for (const text of [summary, rows]) {
        expect(text).not.toMatch(INTERNAL_ID);
        expect(text).not.toMatch(/\bEMAIL\b/);
      }
    });

    it('英文：显示英文人话，没有全大写内部种类 id', async () => {
      i18nState.lang = 'en';
      const { summary, rows } = await openReceipt(['BEARER_TOKEN', 'CARD_NUMBER', 'EMAIL']);
      expect(summary).toContain('Sign-in token 1');
      expect(summary).toContain('Card number 1');
      expect(summary).toContain('Email address 1');
      expect(rows).toContain('Sign-in token');
      expect(rows).toContain('Card number');
      expect(rows).toContain('Email address');
      for (const text of [summary, rows]) {
        expect(text).not.toMatch(INTERNAL_ID);
        expect(text).not.toMatch(/\bEMAIL\b/);
      }
    });

    it.each([
      ['zh', '其他敏感信息'],
      ['en', 'Other sensitive info'],
    ] as const)('%s：表里没有的种类落通用兜底，不露内部 id', async (lang, fallback) => {
      i18nState.lang = lang;
      const { summary, rows } = await openReceipt(['FOO_BAR', 'constructor']);
      expect(summary).toContain(`${fallback} 1`);
      expect(rows).toContain(fallback);
      for (const text of [summary, rows]) {
        expect(text).not.toContain('FOO_BAR');
        expect(text).not.toContain('constructor');
      }
    });
  });
});
