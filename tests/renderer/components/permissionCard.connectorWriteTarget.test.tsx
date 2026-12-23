// @vitest-environment jsdom
// Tool arguments -> ConfirmationGate.buildPreview -> OrchestratorPermissionIsland -> event/ledger -> cards.
// Same harness as permissionCard.connectorApprovalChain.test.tsx: only the renderer transport is a seam.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { AgentEvent, Message, PermissionRequest } from '../../../src/shared/contract';
import type { ParkedApprovalInboxItem } from '../../../src/shared/contract/pendingApproval';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  db: null as Database.Database | null,
  repo: null as unknown,
  pending: null as unknown,
  items: [] as ParkedApprovalInboxItem[],
  logged: vi.fn(),
}));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { info: state.logged, debug: state.logged, warn: state.logged, error: state.logged };
  return { createLogger: () => logger, logger };
});
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => state.language, getHostUiSurface: () => 'desktop' }));
vi.mock('../../../src/host/services/infra/notificationService', () => ({ notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() } }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getSession: (id: string) => (state.repo as SessionRepository).getSession(id),
    getRecentMessages: (id: string, count: number) => (state.repo as SessionRepository).getRecentMessages(id, count),
    getPendingApprovalRepo: () => state.pending,
    getDb: () => state.db,
  }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: state.language === 'en' ? en : zh, language: state.language }) }));
vi.mock('../../../src/renderer/stores/appStore', () => {
  const value = {
    pendingPermissionRequest: null, pendingPermissionSessionId: null,
    queuedPermissionRequests: {}, resolvedPermissionRequests: {},
    setPendingPermissionRequest: vi.fn(), dismissPermissionRequest: vi.fn(), recordPermissionDecision: vi.fn(),
  };
  return { useAppStore: (select?: (v: typeof value) => unknown) => select ? select(value) : value };
});
vi.mock('../../../src/renderer/stores/sessionStore', () => {
  const value = { currentSessionId: 's1', loadSessions: vi.fn(), switchSession: vi.fn(), sessions: [] };
  return { useSessionStore: Object.assign((select: (v: typeof value) => unknown) => select(value), { getState: () => value }) };
});
vi.mock('../../../src/renderer/stores/parkedApprovalStore', () => ({
  useParkedApprovals: () => state.items, refreshParkedApprovals: vi.fn(),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { isAvailable: () => true, invoke: vi.fn() } }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

import { ConfirmationGate } from '../../../src/host/agent/confirmationGate';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { getSessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';
import { AgentEventSchema } from '../../../src/shared/contract/agentEventSchemas';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { ParkedApprovalCards } from '../../../src/renderer/components/features/chat/ParkedApprovalCards';

const UPDATE = 'mcp__kdocs__sheet.update_range_data';
const BATCH = 'mcp__kdocs__sheet.range_data_batch_update';
const FILE = 'Neo 金山文档验收.xlsx';
// Internal names the user must never meet, in either language.
const INTERNAL = /mcp__|update_range_data|batch_update|file_id|worksheet_id|rangeData|range_data|rowFrom|row_from|colTo|col_to|opType|op_type|formula|\bURL\b/;
const cell = (row: number, col: number, formula: string) => ({ opType: 'formula', rowFrom: row, rowTo: row, colFrom: col, colTo: col, formula });
const A1 = { file_id: 'fAccept01', worksheet_id: 1, rangeData: [cell(0, 0, '已确认')] };

let db: Database.Database;
let island: OrchestratorPermissionIsland;
let events: AgentEvent[];

function seedLookups() {
  const repo = state.repo as SessionRepository;
  const add = (id: string, toolName: string, args: object, data: object, at: number) => {
    repo.addMessage('s1', { id: `a-${id}`, role: 'assistant', content: '', timestamp: at, toolCalls: [{ id, name: `mcp__kdocs__${toolName}`, arguments: args }] } as Message);
    repo.addMessage('s1', { id: `t-${id}`, role: 'tool', content: '', timestamp: at + 1, toolResults: [{
      toolCallId: id, success: true, output: JSON.stringify({ code: 0, data }), metadata: { serverName: 'kdocs', toolName },
    }] } as Message);
  };
  add('c1', 'search_files', { keyword: '验收' }, { items: [{ file: { id: 'fAccept01', link_id: 'L1', link_url: 'https://www.kdocs.cn/l/L1', name: FILE } }] }, 10);
  add('c2', 'sheet.get_sheets_info', { file_id: 'fAccept01' }, { detail: { sheetsInfo: [{ sheetId: 1, sheetName: 'Sheet1' }] } }, 20);
}

/** What toolExecutor does for a connector call: preview from the raw arguments, arguments spread into details. */
function request(tool: string, args: Record<string, unknown>, extra: { parked?: boolean; forceConfirm?: boolean } = {}): PermissionRequest {
  if (extra.parked) getPermissionModeManager().markUnattendedSession('s1');
  island = new OrchestratorPermissionIsland({
    getSettings: () => ({ ...DEFAULT_SETTINGS, permissions: {
      ...DEFAULT_SETTINGS.permissions, autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [],
    } }),
    isDevModeAutoApproveEnabled: () => false, getExecutionTopology: () => 'main',
    hasApprovalUi: () => !extra.parked, onEvent: (event) => events.push(event),
    injectedPendingApprovalRepo: state.pending as PendingApprovalRepository,
  });
  const preview = new ConfirmationGate().buildPreview(tool, args, { sessionId: 's1' });
  void island.requestPermission({
    type: 'network', tool, sessionId: 's1', parentToolUseId: 'write-1', forceConfirm: extra.forceConfirm,
    details: { ...args, preview, grantEligible: true },
  });
  const event = events.find((item) => item.type === 'permission_request');
  expect(event).toBeDefined();
  // The renderer receives JSON that passed the event schema, not the host object.
  const parsed = AgentEventSchema.parse(JSON.parse(JSON.stringify(event))) as { data: PermissionRequest };
  return parsed.data;
}

const show = (payload: PermissionRequest) => render(<PermissionCard requestOverride={payload} sessionIdOverride="s1" />);
const actions = () => {
  const p = (state.language === 'en' ? en : zh).decisionCard.permission;
  return { deny: screen.getByRole('button', { name: p.notNow }), allow: screen.queryByRole('button', { name: p.alwaysAllow }) ?? screen.getByRole('button', { name: p.allow }) };
};

describe('online document write: arguments -> approval cards', () => {
  beforeEach(() => {
    db = new Database(':memory:');
    applyTestSessionSchema(db);
    state.db = db;
    state.repo = new SessionRepository(db);
    state.pending = new PendingApprovalRepository(db);
    state.items = [];
    state.language = 'zh';
    state.logged.mockClear();
    events = [];
    resetPermissionModeManager();
    db.prepare(`INSERT INTO sessions (id,title,model_provider,model_name,working_directory,origin,created_at,updated_at)
      VALUES ('s1','更新验收表','test','test','/tmp',?,1,1)`).run(JSON.stringify({ kind: 'manual' }));
  });
  afterEach(() => {
    cleanup();
    island?.drainPendingPermissions();
    db.close();
    state.db = null;
    resetPermissionModeManager();
  });

  it.each([
    ['zh', '文件', '工作表', '更改（共 1 处）'],
    ['en', 'File', 'Sheet', '1 change'],
  ] as const)('%s: file, sheet, cell and value stand above the buttons, nothing internal shows', (language, file, sheet, total) => {
    state.language = language;
    seedLookups();
    const { container } = show(request(UPDATE, A1));
    expect(screen.getByTestId('connector-write-document').textContent).toMatch(new RegExp(`^${file}\\s+${FILE}$`));
    expect(screen.getByTestId('connector-write-sheet').textContent).toMatch(new RegExp(`^${sheet}\\s+Sheet1$`));
    expect(screen.getByTestId('connector-write-total').textContent).toBe(total);
    expect(screen.getAllByTestId('connector-write-change').map((row) => row.textContent)).toEqual(['A1 → 已确认']);
    const face = screen.getByTestId('permission-card-face');
    expect(face.contains(screen.getByTestId('connector-write-target'))).toBe(true);
    expect(face.compareDocumentPosition(actions().allow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.textContent).not.toMatch(INTERNAL);
  });

  it('no name and no sheet argument: says so and gives a recognisable id', () => {
    show(request(UPDATE, { file_id: 'fAccept01', rangeData: A1.rangeData }));
    expect(screen.getByTestId('connector-write-document').textContent).toContain('未取到文件名，编号末尾是 cept01');
    expect(screen.getByTestId('connector-write-sheet').textContent).toMatch(/未指定$/);
  });

  it('48 changes: total and first three on the face, a bounded list below, the rest counted', () => {
    seedLookups();
    const { container } = show(request(BATCH, { file_id: 'fAccept01', worksheet_id: 1, range_data: Array.from({ length: 48 }, (_, i) => ({
      op_type: 'cell_operation_type_formula', row_from: i, row_to: i, col_from: 26, col_to: 26, formula: `第${i + 1}周`,
    })) }));
    const face = within(screen.getByTestId('permission-card-face'));
    expect(face.getByTestId('connector-write-total').textContent).toBe('更改（共 48 处）');
    expect(face.getAllByTestId('connector-write-change').map((row) => row.textContent)).toEqual(['AA1 → 第1周', 'AA2 → 第2周', 'AA3 → 第3周']);
    const details = within(screen.getByTestId('permission-card-details-scroll'));
    expect(details.getAllByTestId('connector-write-change')).toHaveLength(17);
    expect(details.getByTestId('connector-write-more').textContent).toContain('另有 28 处更改未显示');
    expect(container.textContent).not.toMatch(INTERNAL);
    actions();
  });

  it('formatting, merging, pictures, clearing and long values use plain words', () => {
    seedLookups();
    const box = { rowFrom: 0, rowTo: 1, colFrom: 0, colTo: 1 };
    show(request(UPDATE, { ...A1, rangeData: [
      { ...box, opType: 'format' }, { ...box, opType: 'merge' }, { ...box, opType: 'picture' }, { ...box, opType: 'formula', formula: '' }, cell(4, 0, 'x'.repeat(210)),
    ] }));
    expect(screen.getAllByTestId('connector-write-change').map((row) => row.textContent)).toEqual([
      'A1:B2 → 调整格式', 'A1:B2 → 合并单元格', 'A1:B2 → 插入图片', 'A1:B2 → 清空内容', `A5 → ${'x'.repeat(200)}…（另有 10 个字符未显示）`,
    ]);
  });

  it.each([
    ['zh', 'A1 → 只有 3 个看不见的字符', 'A2 → 清空内容'],
    ['en', 'A1 → 3 characters, none visible', 'A2 → Clear the content'],
  ] as const)('%s: content nobody can see is not called clearing', (language, invisible, cleared) => {
    state.language = language;
    show(request(UPDATE, { ...A1, rangeData: [cell(0, 0, ' \u200b\n'), cell(1, 0, '')] }));
    expect(screen.getAllByTestId('connector-write-change').map((row) => row.textContent)).toEqual([invisible, cleared]);
  });

  it.each([
    [UPDATE, 'zh', { rangeData: [{ ...cell(0, 0, '已确认'), rowTo: 'end' }, { ...cell(0, 0, ''), opType: 'merge' }] },
      ['写入内容', '起始行（从 0 数）：0', '写入：已确认', '合并单元格']],
    [BATCH, 'en', { range_data: [{ op_type: 'cell_operation_type_formula', row_from: 0, row_to: 'end', col_from: 0, col_to: 0, formula: '已确认' }, { op_type: 'cell_operation_type_unmerge' }] },
      ['Write content', 'First row (from 0): 0', 'Write: 已确认', 'Other change']],
  ] as const)('%s with unreadable cell positions (%s) falls back to the argument preview in plain words', (tool, language, args, shown) => {
    state.language = language;
    const { container } = show(request(tool, { file_id: 'fAccept01', worksheet_id: 1, ...args }));
    expect(screen.queryByTestId('connector-write-target')).toBeNull();
    for (const text of shown) expect(container.textContent).toContain(text);
    expect(container.textContent).not.toMatch(INTERNAL);
  });

  it.each(['zh', 'en'] as const)('%s: only an always-allow write card states how far the button reaches', (language) => {
    state.language = language;
    const always = request(UPDATE, A1);
    expect(always.details.alwaysAllow).toBe(true);
    const first = show(always);
    expect(screen.getByTestId('connector-write-scope').textContent).toBe(language === 'en'
      ? 'Always allow also covers the same kind of change to anything else in Kingsoft Docs, without asking again.'
      : '始终允许后，对金山文档里其他内容做同类更改也不再询问。');
    first.unmount();

    events = [];
    const once = show(request(UPDATE, A1, { forceConfirm: true }));
    expect(screen.queryByTestId('connector-write-scope')).toBeNull();
    expect(screen.getByTestId('connector-write-target')).toBeTruthy();
    once.unmount();

    events = [];
    show(request('mcp__kdocs__sheet.get_range_data', { file_id: 'fAccept01' }));
    expect(screen.queryByTestId('connector-write-scope')).toBeNull();
    expect(screen.queryByTestId('connector-write-target')).toBeNull();
  });

  it.each([
    ['zh', `文件「${FILE}」 · 工作表「Sheet1」 · 共 2 处更改：A1 → 已确认；A2 → password=***REDACTED***`],
    ['en', `File "${FILE}" · Sheet "Sheet1" · 2 changes: A1 → 已确认; A2 → password=***REDACTED***`],
  ] as const)('%s: a parked approval stores and shows the same target; a live card shows it once; no content in logs', (language, summary) => {
    state.language = language;
    seedLookups();
    const payload = request(UPDATE, { ...A1, url: 'https://www.kdocs.cn/l/L1', rangeData: [cell(0, 0, '已确认'), cell(1, 0, 'password=hunter2')] }, { parked: true });
    const row = db.prepare('SELECT payload_json FROM pending_approvals').get() as { payload_json: string };
    expect((JSON.parse(row.payload_json) as { argsPreview: string }).argsPreview).toBe(summary);
    expect(row.payload_json).not.toContain('hunter2');
    expect(JSON.stringify(state.logged.mock.calls)).not.toMatch(/已确认|hunter2|金山文档验收/);

    const live = show(payload);
    expect(payload.argsPreview).toBe(summary);
    expect(screen.queryByTestId('permission-args-preview')).toBeNull();
    expect(live.container.textContent!.split(FILE)).toHaveLength(2);
    expect(live.container.textContent).not.toContain('hunter2');
    live.unmount();

    state.items = getSessionAutomationService().listParkedApprovals();
    const parked = render(<ParkedApprovalCards />);
    expect(screen.getByTestId('parked-approval-card').textContent).toContain(summary);
    expect(screen.getByTestId('parked-approval-card').textContent).not.toMatch(INTERNAL);
    expect(parked.container.textContent).not.toContain('hunter2');
  });
});
