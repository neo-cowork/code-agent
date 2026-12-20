import { setImmediate } from 'node:timers/promises';
import type { Response } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { getSettings } from '../../../scripts/e2e-core/api';
import { f17 } from '../../../scripts/e2e-core/languageFlow';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

vi.mock('../../../scripts/e2e-core/api', () => ({ getSettings: vi.fn() }));

function switchBack(status: number, body: unknown) {
  let stored = 'en';
  let sidebar = 'New task';
  vi.mocked(getSettings).mockReset().mockImplementation(async () => ({ ui: { language: stored } }));

  const endpoint = '/api/domain/settings/set';
  const response = (language: string, method = 'POST', path = endpoint) => ({
    url: () => `http://localhost${path}`,
    request: () => ({
      method: () => method,
      postDataJSON: () => ({ payload: { ui: { language } } }),
    }),
    ok: () => status >= 200 && status < 300,
    status: () => status,
    json: async () => body,
  } as Response);

  let listening = false;
  const dialog = {
    waitFor: async () => {},
    getByRole: (_role: string, { name }: { name: string | RegExp }) => ({
      waitFor: async () => {},
      first: () => ({
        waitFor: async () => {},
        isEnabled: async () => true,
        click: async () => {
          if (name === '简体中文') {
            expect(listening).toBe(true);
            sidebar = '新任务';
          }
        },
      }),
    }),
  };
  const page = {
    keyboard: { press: async () => {} },
    getByRole: () => dialog,
    getByTestId: () => ({ innerText: async () => sidebar }),
    waitForResponse: async (predicate: (res: Response) => boolean) => {
      listening = true;
      // 点击同步更新侧栏，保存要到下一轮事件循环才完成。
      await setImmediate();
      expect(sidebar).toBe('新任务');
      expect(predicate(response('en'))).toBe(false);
      expect(predicate(response('zh', 'GET'))).toBe(false);
      expect(predicate(response('zh', 'POST', '/api/domain/settings/get'))).toBe(false);
      const saved = response('zh');
      expect(predicate(saved)).toBe(true);
      if (saved.ok()) stored = 'zh';
      return saved;
    },
  };
  return f17.steps[2].run({ page, note: vi.fn() } as unknown as AttemptEnv);
}

describe('F17 切回简体中文', () => {
  it('侧栏先切换时，等本次语言保存成功后才读取设置', async () => {
    await switchBack(200, { success: true });
    expect(getSettings).toHaveBeenCalledTimes(1);
  });

  it.each([
    [503, { success: true }, 'HTTP 503'],
    [200, { success: false, error: { message: 'write failed' } }, 'write failed'],
  ] as const)('保存失败 HTTP %i 时报告原因并停止读取', async (status, body, reason) => {
    await expect(switchBack(status, body)).rejects.toThrow(`保存界面语言 zh 失败：${reason}`);
    expect(getSettings).not.toHaveBeenCalled();
  });
});
