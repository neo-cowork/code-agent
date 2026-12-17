// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsEvent } from '../../../src/shared/contract/settingsEvents';

const mocks = vi.hoisted(() => ({
  listener: undefined as undefined | ((event: unknown) => void),
  settings: {} as Record<string, unknown>,
  fileUnreadable: false,
  native: vi.fn(async () => undefined),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (channel: string, listener: (event: unknown) => void) => {
      if (channel === 'settings:event') mocks.listener = listener;
      return () => { mocks.listener = undefined; };
    },
    invokeDomain: async (_domain: string, action: string) => (action === 'isConfigFileUnreadable' ? mocks.fileUnreadable : mocks.settings),
  },
}));
vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  invokeNativeCommandAction: mocks.native,
  isNativeCommandRuntimeAvailable: () => true,
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: mocks.error, warning: mocks.warning } }));

import { useDesignStore } from '../../../src/renderer/components/design/designStore';
import { KEYBINDINGS_CHANGED_EVENT } from '../../../src/renderer/hooks/useKeybindingsSettings';
import { applyModelSettings } from '../../../src/renderer/services/modelSettings';
import { useSettingsEvents } from '../../../src/renderer/hooks/useSettingsEvents';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAppshotsStore } from '../../../src/renderer/stores/appshotsStore';

const emit = (event: SettingsEvent) => mocks.listener?.(event);

describe('useSettingsEvents', () => {
  const setTheme = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.getState().setLanguage('zh');
    mocks.settings = {
      ui: { theme: 'light', fontSize: 16, language: 'en', disclosureLevel: 'expert' },
      appshots: { enabled: true, targetSession: 'new' },
      keybindings: { version: 1, bindings: { 'session.new': { enabled: true, accelerator: 'Alt+J' } } },
    };
    renderHook(() => useSettingsEvents(setTheme));
  });
  afterEach(cleanup);

  it('界面类设置变了：主题、语言、字号、详细程度立刻跟上，且不重置当前模型', async () => {
    const { modelConfig } = useAppStore.getState();
    emit({ type: 'updated', changed: ['ui'] });
    await waitFor(() => expect(setTheme).toHaveBeenCalledWith('light'));
    expect(useAppStore.getState()).toMatchObject({ language: 'en', disclosureLevel: 'expert' });
    expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('16px');
    expect(useAppStore.getState().modelConfig).toBe(modelConfig);
    expect(mocks.native).not.toHaveBeenCalled();
  });

  it('快捷键和截图去向变了：通知快捷键监听与原生外壳，不碰主题', async () => {
    const onKeys = vi.fn();
    window.addEventListener(KEYBINDINGS_CHANGED_EVENT, onKeys);
    emit({ type: 'updated', changed: ['keybindings', 'appshots'] });
    await waitFor(() => expect(mocks.native).toHaveBeenCalledWith('setAppshotsTargetSession', { newSession: true }));
    window.removeEventListener(KEYBINDINGS_CHANGED_EVENT, onKeys);
    expect((onKeys.mock.calls[0][0] as CustomEvent).detail.bindings['session.new'].accelerator).toBe('Alt+J');
    expect(useAppshotsStore.getState().targetSession).toBe('new');
    expect(setTheme).not.toHaveBeenCalled();
  });

  describe('默认模型', () => {
    const withDefault = (provider: string, touched = 0) => ({
      models: {
        default: provider, defaultProvider: provider, updatedAt: touched,
        providers: { openai: { enabled: true, model: 'gpt-a' }, deepseek: { enabled: true, model: 'ds-a' } },
      },
    });
    const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });
    // 模型设置页正编辑 openai，密钥粘了还没保存
    const editing = { provider: 'openai', model: 'gpt-a', apiKey: 'draft' } as never;
    beforeEach(() => {
      applyModelSettings(withDefault('deepseek') as never);
      useAppStore.setState({ showSettings: false });
    });
    afterEach(() => { useAppStore.setState({ showSettings: false }); });

    it('默认模型变了：当前模型跟着换', async () => {
      mocks.settings = withDefault('openai');
      emit({ type: 'updated', changed: ['models'] });
      await waitFor(() => expect(useAppStore.getState().modelConfig).toMatchObject({ provider: 'openai', model: 'gpt-a' }));
    });

    it('模型设置里别的项变了：不碰当前模型', async () => {
      useAppStore.getState().setModelConfig(editing);
      mocks.settings = withDefault('deepseek', 1);
      emit({ type: 'updated', changed: ['models'] });
      await flush();
      expect(useAppStore.getState().modelConfig).toMatchObject({ provider: 'openai', apiKey: 'draft' });
    });

    it('设置页开着：默认模型变了也不切走正在编辑的服务商和密钥草稿', async () => {
      useAppStore.setState({ showSettings: true });
      useAppStore.getState().setModelConfig(editing);
      mocks.settings = withDefault('openai');
      emit({ type: 'updated', changed: ['models'] });
      await flush();
      expect(useAppStore.getState().modelConfig).toMatchObject({ provider: 'openai', apiKey: 'draft' });
    });
  });

  it('默认生图/生视频模型：启动就套到画布，之后改了也立即跟上', async () => {
    cleanup();
    mocks.settings = { design: { defaultImageModelId: 'cogview-4', defaultVideoModelId: 'wanx2.1-i2v-turbo' } };
    renderHook(() => useSettingsEvents(setTheme));
    await waitFor(() => expect(useDesignStore.getState()).toMatchObject({ imageModel: 'cogview-4', videoModel: 'wanx2.1-i2v-turbo' }));
    mocks.settings = { design: { defaultImageModelId: 'flux-2' } };
    emit({ type: 'updated', changed: ['design'] });
    await waitFor(() => expect(useDesignStore.getState()).toMatchObject({ imageModel: 'flux-2', videoModel: 'wan2.7-t2v' }));
  });

  it('旧版本存下的手动选择不再锁住设置页默认，其他草稿内容保留，且不再写回本机', async () => {
    cleanup();
    localStorage.setItem('code-agent-design', JSON.stringify({
      state: { imageModel: 'flux-2', imageModelUserPicked: true, requirement: '海报' }, version: 1,
    }));
    await useDesignStore.persist.rehydrate();
    mocks.settings = { design: { defaultImageModelId: 'cogview-4' } };
    renderHook(() => useSettingsEvents(setTheme));
    await waitFor(() => expect(useDesignStore.getState()).toMatchObject({ imageModel: 'cogview-4', requirement: '海报' }));
    expect(localStorage.getItem('code-agent-design')).not.toContain('imageModel":');
  });

  it('启动时没读出设置文件：说清正在用默认设置、原文件还在；切换语言不重复提示', async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.error).not.toHaveBeenCalled();
    cleanup();
    mocks.fileUnreadable = true;
    const { rerender } = renderHook(() => useSettingsEvents(setTheme));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringMatching(/默认设置.*没有删/), undefined, 0));
    act(() => useAppStore.getState().setLanguage('en'));
    rerender();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.error).toHaveBeenCalledTimes(1);
    mocks.fileUnreadable = false;
  });

  it('设置文件写错：说清哪一项、现在用的是哪份', () => {
    emit({ type: 'file-problem', rejected: true, problems: [{ kind: 'type', path: 'ui.fontSize', expected: 'number', actual: 'string' }] });
    expect(mocks.error).toHaveBeenCalledWith(expect.stringMatching(/没有采用.*ui\.fontSize.*仍用改动前/));
    emit({ type: 'file-problem', rejected: false, problems: [{ kind: 'unknown', path: 'ui.tehme' }] });
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('ui.tehme'));
  });
});
