// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsEvent } from '../../../src/shared/contract/settingsEvents';

const mocks = vi.hoisted(() => ({
  listener: undefined as undefined | ((event: unknown) => void),
  settings: {} as Record<string, unknown>,
  native: vi.fn(async () => undefined),
  applyModels: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (channel: string, listener: (event: unknown) => void) => {
      if (channel === 'settings:event') mocks.listener = listener;
      return () => { mocks.listener = undefined; };
    },
    invokeDomain: async () => mocks.settings,
  },
}));
vi.mock('../../../src/renderer/services/modelSettings', () => ({ applyModelSettings: mocks.applyModels }));
vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  invokeNativeCommandAction: mocks.native,
  isNativeCommandRuntimeAvailable: () => true,
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: mocks.error, warning: mocks.warning } }));

import { KEYBINDINGS_CHANGED_EVENT } from '../../../src/renderer/hooks/useKeybindingsSettings';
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
    emit({ type: 'updated', changed: ['ui'] });
    await waitFor(() => expect(setTheme).toHaveBeenCalledWith('light'));
    expect(useAppStore.getState()).toMatchObject({ language: 'en', disclosureLevel: 'expert' });
    expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('16px');
    expect(mocks.applyModels).not.toHaveBeenCalled();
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

  it('设置文件写错：说清哪一项、现在用的是哪份', () => {
    emit({ type: 'file-problem', rejected: true, problems: [{ kind: 'type', path: 'ui.fontSize', expected: 'number', actual: 'string' }] });
    expect(mocks.error).toHaveBeenCalledWith(expect.stringMatching(/没有采用.*ui\.fontSize.*仍用改动前/));
    emit({ type: 'file-problem', rejected: false, problems: [{ kind: 'unknown', path: 'ui.tehme' }] });
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('ui.tehme'));
  });
});
