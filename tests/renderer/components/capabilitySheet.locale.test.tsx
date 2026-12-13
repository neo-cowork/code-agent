// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { WorkbenchCapabilitySheetLite } from '../../../src/renderer/components/workbench/WorkbenchCapabilitySheetLite';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { buildWorkbenchMcpRegistryItem } from '../../../src/renderer/utils/workbenchCapabilityRegistry';

const initialLanguage = useAppStore.getState().language;

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: initialLanguage });
});

for (const language of ['zh', 'en'] as const) {
  for (const transport of ['stdio', 'in-process', 'http-streamable'] as const) {
    it.each([true, false])(`${language} ${transport} enabled=%s shows localized details`, (enabled) => {
      useAppStore.setState({ language });
      const capability = buildWorkbenchMcpRegistryItem({
        kind: 'mcp', id: 'file-search', label: 'Search', selected: true,
        enabled, transport, status: 'connected', toolCount: 7, resourceCount: 3,
      });
      render(<WorkbenchCapabilitySheetLite isOpen capability={capability} runningActionKey={null}
        onQuickAction={async () => undefined} onClose={() => undefined} />);
      const text = screen.getByRole('dialog').textContent ?? '';
      expect(text).not.toMatch(/transport:|http-streamable|stdio|in-process|tools:|resources:/i);
      if (language === 'en') {
        expect(text).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
        expect(text).toContain(enabled ? 'Enabled' : 'Disabled');
      } else {
        expect(text).toContain(enabled ? '当前已启用' : '当前已停用');
      }
      const counts = language === 'en' ? '7 tools / 3 resources' : '7 工具 / 3 资源';
      expect(text.split(counts)).toHaveLength(enabled ? 2 : 1);
    });
  }
}

it('uses the registered service name and singular units in English', () => {
  useAppStore.setState({ language: 'en' });
  const capability = buildWorkbenchMcpRegistryItem({
    kind: 'mcp', id: 'memory-kv', label: 'memory-kv', selected: false,
    enabled: true, transport: 'in-process', status: 'connected', toolCount: 1, resourceCount: 1,
  });
  render(<WorkbenchCapabilitySheetLite isOpen capability={capability} runningActionKey={null}
    onQuickAction={async () => undefined} onClose={() => undefined} />);
  expect(screen.getByRole('dialog', { name: 'Memory store' }).textContent).toContain('1 tool / 1 resource ·');
});
