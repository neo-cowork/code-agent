// @vitest-environment jsdom
// N-EVAL-ATTRIBUTION-CODEBOOK-K3 验收④：feedbackHookCommand 有界面可填。
// 刀 2 只加了配置键与读取方（feedbackHook.ts），没有输入框 = 抽屉里那个一键永远
// 退化成「复制 fb add 命令」——装好没接电。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const invokeDomain = vi.hoisted(() => vi.fn());
const isWebMode = vi.hoisted(() => vi.fn(() => false));
// 界面语言开关：默认中文，英文用例在用例体内切到 'en'，afterEach 复位。
const uiLanguage = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: uiLanguage.value === 'en' ? en : zh, language: uiLanguage.value }),
}));
const isAdmin = vi.hoisted(() => ({ value: true }));
vi.mock('../../../src/renderer/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { isAdmin: boolean } }) => unknown) => selector({ user: { isAdmin: isAdmin.value } }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain, on: vi.fn() },
}));

import PrivacySettings from '../../../src/renderer/components/features/settings/tabs/PrivacySettings';

afterEach(() => {
  cleanup();
  isWebMode.mockReturnValue(false);
  isAdmin.value = true;
  uiLanguage.value = 'zh';
});

function mockIpc(settings: Record<string, unknown>): void {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  invokeDomain.mockImplementation((domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(settings);
    if (domain === IPC_DOMAINS.SETTINGS && action === 'set') return Promise.resolve(undefined);
    if (domain === IPC_DOMAINS.PII && action === 'setup:status') {
      return Promise.resolve({ state: 'idle', startedAt: null, error: null, logTail: [] });
    }
    if (domain === IPC_DOMAINS.PII && action === 'setup:isReady') {
      return Promise.resolve({ ready: false, envFile: { exists: false, hasPiiKeys: false }, pythonPath: null, modelOnnx: null });
    }
    throw new Error(`Unexpected call ${domain}:${action}`);
  });
}

// N-FIX-PRIVACY-EVAL-FEEDBACK-HOOK-JARGON：默认可见文案（段落 + 输入框占位提示）不许出现命令行黑话，
// 也不许带开发者本机路径。技术细节只准住在默认折叠的「高级」说明里。
const VISIBLE_JARGON_TOKENS = ['fb add', 'NEO_EVAL_FEEDBACK_DIR', '~/Downloads', 'shell', 'JSON'] as const;

function expectNoVisibleJargon(text: string): void {
  for (const token of VISIBLE_JARGON_TOKENS) {
    expect(text, `默认可见文案不该出现「${token}」`).not.toContain(token);
  }
}

describe('PrivacySettings 评测反馈池钩子命令', () => {
  it('管理员未配置时可展开高级说明，输入命令后离焦保存', async () => {
    mockIpc({});
    render(<PrivacySettings />);

    const input = await screen.findByTestId<HTMLInputElement>('eval-feedback-hook-command');
    expect(input.value).toBe('');
    expect(input.disabled).toBe(false);
    expect(screen.getByTestId('eval-feedback-hook-advanced-toggle').getAttribute('aria-expanded')).toBe('false');

    fireEvent.change(input, { target: { value: '  fb add  ' } });
    fireEvent.blur(input);
    expect(await screen.findByText(zh.settings.privacy.evaluation.savedHint)).toBeTruthy();
    expect(invokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.SETTINGS, 'set', { evaluation: { feedbackHookCommand: 'fb add' } },
    );
  });

  it.each([
    ['zh', zh],
    ['en', en],
  ] as const)('%s：管理员已配置时回显命令，展开后显示完整技术说明', async (language, translations) => {
    uiLanguage.value = language;
    mockIpc({ evaluation: { feedbackHookCommand: 'fb add' } });
    render(<PrivacySettings />);

    const input = await screen.findByDisplayValue<HTMLInputElement>('fb add');
    expect(input.disabled).toBe(false);
    const toggle = screen.getByTestId('eval-feedback-hook-advanced-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('eval-feedback-hook-advanced-body').textContent)
      .toBe(translations.settings.privacy.evaluation.advancedBody);
  });

  it.each([
    ['zh', zh],
    ['en', en],
  ] as const)('%s：非管理员已配置时只读且没有高级入口和技术说明', async (language, translations) => {
    isWebMode.mockReturnValue(true);
    isAdmin.value = false;
    uiLanguage.value = language;
    mockIpc({ evaluation: { feedbackHookCommand: 'fb add' } });
    render(<PrivacySettings />);

    const input = await screen.findByTestId<HTMLInputElement>('eval-feedback-hook-command');
    await waitFor(() => expect(input.value).toBe('fb add'));
    expect(input.disabled).toBe(true);
    const section = screen.getByTestId('eval-feedback-hook-section');
    const { evaluation } = translations.settings.privacy;
    expect(section.textContent).toContain(evaluation.title);
    expect(section.textContent).toContain(evaluation.body);
    expect(section.textContent).toContain(evaluation.adminHint);
    expect(screen.queryByTestId('eval-feedback-hook-advanced-toggle')).toBeNull();
    expect(screen.queryByTestId('eval-feedback-hook-advanced-body')).toBeNull();
    expect(section.textContent).not.toContain('NEO_EVAL_FEEDBACK_DIR');
    expect(section.textContent).not.toContain('--from-dir');
  });

  it('没配过时为空，填完离焦落进 settings.evaluation.feedbackHookCommand', async () => {
    mockIpc({});
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));

    fireEvent.change(input, { target: { value: '  fb add --from-dir "$NEO_EVAL_FEEDBACK_DIR"  ' } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'set',
        { evaluation: { feedbackHookCommand: 'fb add --from-dir "$NEO_EVAL_FEEDBACK_DIR"' } },
      );
    });
  });

  it('已配置的命令回显，清空后落空串（退回复制命令文本那条路）', async () => {
    mockIpc({ evaluation: { feedbackHookCommand: 'fb add' } });
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('fb add'));

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'set',
        { evaluation: { feedbackHookCommand: '' } },
      );
    });
  });

  it('技术说明写明证据先落盘、目录经环境变量传入', () => {
    expect(zh.settings.privacy.evaluation.advancedBody).toContain('NEO_EVAL_FEEDBACK_DIR');
    expect(zh.settings.privacy.evaluation.advancedBody).toContain('证据');
  });

  // N-FIX-PRIVACY-EVAL-FEEDBACK-HOOK-JARGON：中英文一起钉死。六个默认可见的键 + 折叠按钮文字
  // 都不许带 fb add / JSON / shell / 环境变量名 / 本机路径（~/、Downloads、fleet-console）/ 内部叫法「宿主」。
  it.each([
    ['zh', zh],
    ['en', en],
  ] as const)('%s：默认可见的六个键里没有命令行黑话和本机路径', (_language, translations) => {
    const { evaluation } = translations.settings.privacy;
    const visibleKeys = [
      'title',
      'description',
      'label',
      'body',
      'placeholder',
      'adminHint',
    ] as const;
    for (const key of visibleKeys) {
      const text: string = evaluation[key];
      for (const token of ['fb add', 'JSON', 'shell', 'NEO_EVAL_FEEDBACK_DIR', '~/', 'Downloads', 'fleet-console', '宿主']) {
        expect(text, `${key} 不该出现「${token}」`).not.toContain(token);
      }
      // 内部把运行 Neo 的那一侧叫 host：对用户只说电脑，不说 host。
      expect(text, `${key} 不该出现「host」`).not.toMatch(/\bhost\b/i);
    }
    expectNoVisibleJargon(translations.settings.privacy.evaluation.advancedToggle);
    // 技术细节确实还在，只是搬进了默认折叠的那一段；示例不带任何个人目录。
    expect(evaluation.advancedBody).toContain('NEO_EVAL_FEEDBACK_DIR');
    expect(evaluation.advancedBody).toContain('fb add --from-dir "$NEO_EVAL_FEEDBACK_DIR"');
    expect(evaluation.advancedBody).not.toMatch(/~\/|Downloads|fleet-console/);
  });

  it.each([
    ['zh', zh],
    ['en', en],
  ] as const)('%s：默认渲染时整段文字和输入框占位提示都不含黑话，「高级」说明没渲染', async (language, _translations) => {
    uiLanguage.value = language;
    mockIpc({});
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));

    const section = screen.getByTestId('eval-feedback-hook-section');
    expectNoVisibleJargon(section.textContent ?? '');
    expectNoVisibleJargon((input as HTMLInputElement).placeholder);
    expect(screen.queryByTestId('eval-feedback-hook-advanced-body')).toBeNull();
    expect(screen.getByTestId('eval-feedback-hook-advanced-toggle').getAttribute('aria-expanded')).toBe('false');
  });

  it('点「高级」才展开技术说明：环境变量名和示例命令展开后才看得见，再点收起', async () => {
    mockIpc({});
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));
    const section = screen.getByTestId('eval-feedback-hook-section');
    const toggle = screen.getByTestId('eval-feedback-hook-advanced-toggle');
    expect(section.textContent).not.toContain('NEO_EVAL_FEEDBACK_DIR');
    // 说明段没渲染时按钮不带 aria-controls，不留指向空处的引用。
    expect(toggle.getAttribute('aria-controls')).toBeNull();
    // sm 按钮图标槽为 14px（h-3.5 w-3.5）；未设尺寸时 Lucide 默认 24px 会往下撑出按钮底边。
    const collapsedIcon = toggle.querySelector('svg');
    expect(collapsedIcon?.getAttribute('class')).toContain('h-3.5');
    expect(collapsedIcon?.getAttribute('class')).toContain('w-3.5');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const expandedIcon = toggle.querySelector('svg');
    expect(expandedIcon?.getAttribute('class')).toContain('h-3.5');
    expect(expandedIcon?.getAttribute('class')).toContain('w-3.5');
    const advancedBody = screen.getByTestId('eval-feedback-hook-advanced-body');
    expect(advancedBody.textContent).toContain('NEO_EVAL_FEEDBACK_DIR');
    expect(section.textContent).toContain(zh.settings.privacy.evaluation.advancedBody);
    // 读屏要能顺着 aria-controls 找到被展开的那一段。
    const controls = toggle.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls as string)).toBe(advancedBody);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBeNull();
    expect(screen.queryByTestId('eval-feedback-hook-advanced-body')).toBeNull();
  });

  // 命令在运行 Neo 的那台电脑上执行：web 上的非管理员看得到但改不了（host 侧 adminOnlyKeys 也拦一道）。
  // 管理员提示对非管理员是默认可见的，所以同样不许带黑话。
  it.each([
    ['zh', zh],
    ['en', en],
  ] as const)('%s：非管理员在 web 上只读：输入框 disabled，管理员提示不含黑话', async (language, translations) => {
    isWebMode.mockReturnValue(true);
    isAdmin.value = false;
    uiLanguage.value = language;
    mockIpc({ evaluation: { feedbackHookCommand: 'fb add' } });
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(true));
    expect(screen.getByText(translations.settings.privacy.evaluation.adminHint)).toBeTruthy();

    const section = screen.getByTestId('eval-feedback-hook-section');
    expectNoVisibleJargon(section.textContent ?? '');
    expectNoVisibleJargon((input as HTMLInputElement).placeholder);
  });

  // FB-155：web 模式下 PrivacySettings 整页短路成横幅，钩子段被短路在后面永远不渲染。
  // 组件级直渲染（上面两条）走的是 isWebMode()=false 分支，绿了也不代表 web 上能配。
  it('web 模式下钩子段照样渲染，能回显已配命令并保存', async () => {
    isWebMode.mockReturnValue(true);
    mockIpc({ evaluation: { feedbackHookCommand: 'fb add' } });
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('fb add'));

    fireEvent.change(input, { target: { value: 'fb add --from-dir "$NEO_EVAL_FEEDBACK_DIR"' } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'set',
        { evaluation: { feedbackHookCommand: 'fb add --from-dir "$NEO_EVAL_FEEDBACK_DIR"' } },
      );
    });
  });

  // 命令由宿主用系统 shell 执行：web 上的非管理员看得到但改不了（host 侧 adminOnlyKeys 也拦一道）。
  it('非管理员在 web 上只读：输入框 disabled 并给出管理员提示', async () => {
    isWebMode.mockReturnValue(true);
    isAdmin.value = false;
    mockIpc({ evaluation: { feedbackHookCommand: 'fb add' } });
    render(<PrivacySettings />);

    const input = await screen.findByTestId('eval-feedback-hook-command');
    await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(true));
    expect(screen.getByText(zh.settings.privacy.evaluation.adminHint)).toBeTruthy();
  });
});
