// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { checkQuickModelAuth } from '../../../src/host/diagnostics/checks/quickModelAuth';
import type { QuickModelFailureReason } from '../../../src/host/model/quickModel';
import { checkMcpServers } from '../../../src/host/diagnostics/checks/mcp';
import { doctorCopy } from '../../../src/host/diagnostics/i18n/doctorCopy';
import type { DoctorItem } from '../../../src/host/diagnostics/types';
import { SettingsModal } from '../../../src/renderer/components/features/settings/SettingsModal';
import { localizeSettingsTerms } from '../../../src/renderer/i18n/settingsVocabulary';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useDoctorStore } from '../../../src/renderer/stores/doctorStore';

vi.mock('../../../src/host/session/sessionTitleHostPrompt', () => ({ readUiLanguage: () => 'zh' }));
const quick = vi.hoisted(() => ({ getQuickModelAuthFailure: vi.fn(), getQuickModelFailure: vi.fn() }));
vi.mock('../../../src/host/model/quickModel', () => quick);
const getServerStates = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/mcp/mcpClient', () => ({ getMCPClient: () => ({ getServerStates }) }));
vi.mock('../../../src/renderer/services/ipcService', () => {
  const invokeDomain = vi.fn(async () => null);
  return { invokeDomain, default: { invokeDomain, invoke: vi.fn(async () => null), on: () => () => {}, isAvailable: () => true } };
});

afterEach(cleanup);

const sentinel = '987654';
const rawError = 'Connection refused';
const exemptions = [
  /\b(?:MCP|Node\.js|SQLite|Browser Relay|JSON|HTTP|API(?= 请求))\b/g,
  /\bv\d+(?:\.\d+)*\b/g, // versions
  /(?<=\d)\s*(?:ms|MB|s|%)(?![a-z])/gi, // measured values
];

function checkField(text: string, source: string, verbatim?: string) {
  expect(text, source).toContain(localizeSettingsTerms(source, 'zh'));
  if (!/\p{Script=Han}/u.test(text)) return;
  // Strip only the supplied server name or raw diagnostic payload in its own field.
  let rest = verbatim ? text.replace(verbatim, '') : text;
  for (const pattern of exemptions) rest = rest.replace(pattern, '');
  expect(rest.replaceAll(sentinel, ''), source).not.toMatch(/[a-z]/i);
}

it('renders every Chinese doctor field without ordinary English words', async () => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  Element.prototype.scrollIntoView = vi.fn();
  getServerStates.mockReturnValueOnce([
    { config: { name: 'memory-kv' }, status: 'connected', toolCount: 5, resourceCount: 1 },
    { config: { name: 'git' }, status: 'error', error: rawError },
  ]).mockReturnValueOnce([]);

  const items = [...checkMcpServers(), ...checkMcpServers()];
  const copy = doctorCopy();
  for (const group of Object.values(copy)) {
    for (const leaf of Object.values(group)) {
      const text = typeof leaf === 'function' ? leaf(leaf === copy.quickModel.callFailed ? 'not_configured' : sentinel, sentinel, sentinel) : leaf;
      items.push({ category: 'mcp', status: 'warn', name: text, message: text, suggestion: text });
    }
  }
  const reasons: Record<QuickModelFailureReason, number | undefined> = {
    not_configured: undefined, limiter_unavailable: undefined, rate_limited: 429,
    server_error: 503, http_error: 400, auth_failed: 401, invalid_response: 200,
    empty_response: 200, truncated_response: 200, transport_error: undefined,
  };
  const quickItems = checkQuickModelAuth();
  quick.getQuickModelAuthFailure.mockReturnValueOnce({ provider: sentinel, model: sentinel, status: 401 });
  quickItems.push(...checkQuickModelAuth());
  for (const [failureReason, status] of Object.entries(reasons)) {
    quick.getQuickModelFailure.mockReturnValueOnce({ failureReason, status });
    quickItems.push(...checkQuickModelAuth());
  }
  expect(quickItems).toHaveLength(Object.keys(reasons).length + 2);
  useDoctorStore.setState({
    isRunning: false, runningCategory: null, lastError: null, startupCheckDone: true,
    report: { timestamp: 1_720_000_000_000, durationMs: 1200, items: [...items, ...quickItems],
      summary: { pass: 1, fail: quickItems.length, skip: 2, warn: items.length - 3 } },
  });
  useAppStore.setState({ language: 'zh', cloudUIStrings: null, settingsInitialTab: 'doctor' });
  render(<SettingsModal />);
  await screen.findByTestId('doctor-recheck-mcp', {}, { timeout: 10000 });
  function checkRows(category: string, entries: DoctorItem[]) {
    const header = screen.getByTestId('doctor-recheck-' + category);
    const rows = Array.from(header.parentElement!.nextElementSibling!.children);
    expect(rows).toHaveLength(entries.length);
    entries.forEach((item: DoctorItem, index) => {
      const row = rows[index];
      const button = row.querySelector('button')!;
      if (item.suggestion && item.status !== 'fail') fireEvent.click(button);
      const [name, message] = Array.from(button.children[1].children, el => el.textContent ?? '');
      checkField(name, item.name, category === 'mcp' && index < 2 ? item.name : undefined);
      checkField(message, item.message, item.details);
      if (item.suggestion) checkField(row.children[1].querySelector('div')!.textContent ?? '', item.suggestion);
      if (item.details) expect(row.querySelector('pre')?.textContent).toBe(item.details);
    });
    return rows;
  }
  checkRows('provider_health', quickItems);
  const rows = checkRows('mcp', items);
  expect(rows[0].textContent).toContain('memory-kv已连接 · 5 工具 · 1 资源');
  expect(rows[1].textContent).toContain('git连接错误 · 错误：Connection refused');
  expect(rows[2].textContent).toContain('MCP 服务器尚未配置任何 MCP 服务器');
}, 20000);
