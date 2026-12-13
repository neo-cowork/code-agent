// Blocked-state text for connectors and MCP servers follows the UI language on every status branch.
// Production path: buildWorkbenchCapabilityRegistry (what useWorkbenchCapabilityRegistry calls) builds the
// blocked reason; MCPSettings shows blockedReason.detail and getWorkbenchCapabilityTitle builds the hover text.
import { en } from '../../../src/renderer/i18n/en';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConnectorStatusSummary } from '../../../src/shared/ipc';
import type { MCPServerStateSummary } from '../../../src/renderer/hooks/useMcpServerStates';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import {
  buildWorkbenchCapabilityRegistry,
  getWorkbenchCapabilityBlockedState,
  type WorkbenchCapabilityRegistryItem,
} from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import {
  getMcpTrustSummary,
  getWorkbenchCapabilityTitle,
  getWorkbenchReferenceTitle,
} from '../../../src/renderer/utils/workbenchPresentation';

// Han, CJK punctuation, full-width forms and the curly quotes Chinese copy uses.
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef\u2018\u2019\u201c\u201d]/u;

type McpCase = { name: string; status: MCPServerStateSummary['status']; enabled: boolean; code: string; severity: string; zhDetail: string; zhHint: string };

const MCP_CASES: McpCase[] = [
  { name: 'disabled', status: 'lazy', enabled: false, code: 'mcp_disconnected', severity: 'warning',
    zhDetail: 'github 已停用，本轮不会调用。', zhHint: '在连接器页重新启用后再试。' },
  { name: 'disabled while disconnected', status: 'disconnected', enabled: false, code: 'mcp_disconnected', severity: 'warning',
    zhDetail: 'github 已停用，本轮不会调用。', zhHint: '在连接器页重新启用后再试。' },
  { name: 'on demand', status: 'lazy', enabled: true, code: 'mcp_disconnected', severity: 'warning',
    zhDetail: 'github 需要时自动连接，目前还没连上。', zhHint: '去 MCP Settings 检查服务状态后再试。' },
  { name: 'disconnected', status: 'disconnected', enabled: true, code: 'mcp_disconnected', severity: 'warning',
    zhDetail: 'MCP github 当前状态为 未连接，本轮不会调用。', zhHint: '去 MCP Settings 检查服务状态后再试。' },
  { name: 'connecting', status: 'connecting', enabled: true, code: 'mcp_disconnected', severity: 'warning',
    zhDetail: 'MCP github 当前状态为 连接中，本轮不会调用。', zhHint: '去 MCP Settings 检查服务状态后再试。' },
  { name: 'error', status: 'error', enabled: true, code: 'mcp_error', severity: 'error',
    zhDetail: 'MCP github 当前状态为 error，本轮不会调用。', zhHint: '去 MCP Settings 查看报错并修复后重试。' },
];

type ConnectorCase = { name: string; status: Partial<ConnectorStatusSummary>; code: string; severity: string; zhDetail: string; zhHint: string };

const CONNECTOR_CASES: ConnectorCase[] = [
  { name: 'unchecked', status: { readiness: 'unchecked' }, code: 'connector_unverified', severity: 'warning',
    zhDetail: 'Notes已启用，等待检查授权。', zhHint: '请先检查访问权限。检查时可能会打开本地应用或显示系统授权提示。' },
  { name: 'failed', status: { readiness: 'failed' }, code: 'connector_auth_failed', severity: 'error',
    zhDetail: 'Notes的访问检查失败。', zhHint: '请打开本地应用，确认已登录并允许访问，再检查一次。' },
  { name: 'disconnected', status: {}, code: 'connector_disconnected', severity: 'warning',
    zhDetail: 'Notes当前未连接。', zhHint: '请先启用连接器，再检查访问权限。' },
];

function buildMcpItem(testCase: McpCase) {
  const registry = buildWorkbenchCapabilityRegistry({
    mountedSkills: [], availableSkills: [], selectedSkillIds: [],
    connectorStatuses: [], selectedConnectorIds: [],
    mcpServerStates: [{
      config: { name: 'github', type: 'stdio', enabled: testCase.enabled },
      status: testCase.status, toolCount: 0, resourceCount: 0,
    } as MCPServerStateSummary],
    selectedMcpServerIds: ['github'],
  });
  return registry.mcpServers[0];
}

function buildConnectorItem(status: Partial<ConnectorStatusSummary>): WorkbenchCapabilityRegistryItem {
  const registry = buildWorkbenchCapabilityRegistry({
    mountedSkills: [], availableSkills: [], selectedSkillIds: [],
    connectorStatuses: [{ id: 'notes', label: 'Notes', connected: false, capabilities: ['list_notes'], ...status } as ConnectorStatusSummary],
    selectedConnectorIds: ['notes'],
    mcpServerStates: [], selectedMcpServerIds: [],
  });
  return registry.connectors[0];
}

afterEach(() => {
  useAppStore.setState({ language: 'zh' });
});

describe('MCP blocked state follows the UI language', () => {
  it.each(MCP_CASES)('en: $name has no Chinese in the status cell text or the hover title', (testCase) => {
    useAppStore.setState({ language: 'en' });
    const item = buildMcpItem(testCase);
    const blocked = item.blockedReason;
    expect(blocked).toMatchObject({ code: testCase.code, severity: testCase.severity });
    expect(blocked?.detail).toContain('github');
    expect(blocked?.detail).not.toMatch(CJK);
    expect(blocked?.hint).not.toMatch(CJK);
    expect(blocked?.hint.length).toBeGreaterThan(0);
    const title = getWorkbenchCapabilityTitle(item, { locale: 'en' });
    expect(title).not.toMatch(/transport:|stdio/i);
    expect(title).toContain('status: ');
    expect(title).toContain(blocked?.detail);
    expect(title).toContain(blocked?.hint);
    expect(title).not.toMatch(CJK);
    // The sheet falls back to this helper when a capability is not selected for the message.
    expect(getWorkbenchCapabilityBlockedState({ ...item, blockedReason: undefined })).toEqual(blocked);
  });

  it.each(MCP_CASES)('zh: $name keeps the current Chinese text', (testCase) => {
    useAppStore.setState({ language: 'zh' });
    const item = buildMcpItem(testCase);
    expect(item.blockedReason).toEqual({
      code: testCase.code, detail: testCase.zhDetail, hint: testCase.zhHint, severity: testCase.severity,
    });
    const title = getWorkbenchCapabilityTitle(item, { locale: 'zh' });
    expect(title).toContain(`${testCase.zhDetail}\n${testCase.zhHint}`);
    expect(title).not.toMatch(/transport:|http-streamable|stdio/i);
  });

  it('a connected server has no blocked state in either language', () => {
    for (const language of ['en', 'zh'] as const) {
      useAppStore.setState({ language });
      expect(buildMcpItem({ ...MCP_CASES[2], status: 'connected' }).blockedReason).toBeUndefined();
    }
  });

  it.each(['en', 'zh'] as const)('%s omits transport from both titles', (locale) => {
    useAppStore.setState({ language: locale });
    const reference = {
      ...buildMcpItem(MCP_CASES[3]),
      transport: 'http-streamable' as const,
      invoked: true,
    };
    for (const title of [getWorkbenchReferenceTitle(reference, { locale }), getWorkbenchCapabilityTitle(reference, { locale })]) {
      expect(title).toContain(locale === 'en' ? 'status: disconnected' : '状态: 未连接');
      expect(title).not.toMatch(/transport:|http-streamable/i);
    }
  });

  it('uses English trust labels even with a Chinese UI', () => {
    useAppStore.setState({ language: 'zh' });
    const server = buildMcpItem({ ...MCP_CASES[2], status: 'connected' });
    const summary = getMcpTrustSummary(server, en.settings.mcp.trustSummary);
    expect(summary).toContain('0 tools / 0 resources');
    expect(summary).not.toMatch(CJK);
    expect(summary).not.toContain('stdio');
  });
});

describe('connector blocked state follows the UI language', () => {
  it.each(CONNECTOR_CASES)('en: $name has no Chinese in the detail, hint or hover title', (testCase) => {
    useAppStore.setState({ language: 'en' });
    const item = buildConnectorItem(testCase.status);
    const blocked = item.blockedReason;
    expect(blocked).toMatchObject({ code: testCase.code, severity: testCase.severity });
    expect(blocked?.detail).toContain('Notes');
    expect(blocked?.detail).not.toMatch(CJK);
    expect(blocked?.hint).not.toMatch(CJK);
    expect(getWorkbenchCapabilityTitle(item, { locale: 'en' })).not.toMatch(CJK);
  });

  it.each(CONNECTOR_CASES)('zh: $name keeps the current Chinese text', (testCase) => {
    useAppStore.setState({ language: 'zh' });
    expect(buildConnectorItem(testCase.status).blockedReason).toEqual({
      code: testCase.code, detail: testCase.zhDetail, hint: testCase.zhHint, severity: testCase.severity,
    });
  });

  it('access denied by the system: guidance follows the UI language', () => {
    const denied = { readiness: 'failed', errorCode: 'not_authorized' } as Partial<ConnectorStatusSummary>;
    useAppStore.setState({ language: 'en' });
    const en = buildConnectorItem(denied).blockedReason;
    expect(en).toMatchObject({ code: 'connector_auth_failed', severity: 'error' });
    expect(en?.detail).not.toMatch(CJK);
    expect(en?.detail.length).toBeGreaterThan(0);
    useAppStore.setState({ language: 'zh' });
    const zh = buildConnectorItem(denied).blockedReason;
    expect(zh).toMatchObject({ code: 'connector_auth_failed', severity: 'error' });
    expect(zh?.detail).toMatch(/[\u4e00-\u9fff]/u);
  });
});
