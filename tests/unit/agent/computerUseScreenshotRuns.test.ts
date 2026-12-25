// ============================================================================
// 装了 Computer Use 后整轮跑：主链与 delegate_task 后台任务都能把 screenshot / ocr_search
// 加载进来并执行，截图落在 <数据目录>/tool-screenshots/<会话>/（N-FIX-CU-SCREENSHOT-UNAVAILABLE-IN-TASK）
// ----------------------------------------------------------------------------
// 真入口：PluginRegistry.installBuiltinCapability 激活插件；主链 AgentOrchestrator.sendMessage；
// 后台 delegate_task 的 executeDelegateTask → 指挥台 spawn → TaskManager.startBackgroundTask。
// 替身：模型回复（ModelRouter.inference）、系统截屏命令（exec 里的 screencapture / import，
// 照命令里的输出路径写一张 PNG）、vision-ocr 二进制（visionOcr）；持久层沿用
// delegatedPromptPersistence.test.ts 的做法（内存 SQLite + 真 SessionRepository，getDatabase /
// sessionManager 指向它），并静音与本链路无关的 agentRequirementsAnalyzer / agentRoutingResolver / userReturn。
// 委派、插件激活、预载、工具表收窄、未加载工具自愈、执行链全部走生产代码。
// ============================================================================

import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session, ToolCall, ToolDefinition } from '../../../src/shared/contract';
import type { ModelMessage } from '../../../src/host/model/types';
import type { ConfigService } from '../../../src/host/services/core/configService';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';

const osCapture = vi.hoisted(() => ({
  commands: [] as string[],
  png: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
}));
const OCR_TEXT = vi.hoisted(() => 'Finder 访达 微信 WeChat');

// 只接管系统截屏命令（macOS screencapture / Linux import）：照命令里的输出路径写一张 PNG，
// 其余命令原样交给真 exec（含 promisify 形态）。
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  type Exec = ((...args: unknown[]) => unknown) & { [key: symbol]: (...args: unknown[]) => Promise<unknown> };
  const realExec = actual.exec as unknown as Exec;
  const captureTarget = (command: unknown): string | undefined => (
    typeof command === 'string' && /^(?:screencapture|import -window root)\b/.test(command)
      ? /"([^"]+\.png)"\s*$/.exec(command)?.[1]
      : undefined
  );
  const capture = (command: string, target: string): void => {
    osCapture.commands.push(command);
    writeFileSync(target, osCapture.png);
  };
  const exec = Object.assign((...args: unknown[]) => {
    const target = captureTarget(args[0]);
    if (!target) return realExec(...args);
    capture(args[0] as string, target);
    const callback = args.find((arg) => typeof arg === 'function') as ((error: null, stdout: string, stderr: string) => void) | undefined;
    queueMicrotask(() => callback?.(null, '', ''));
    return undefined;
  }, {
    [promisify.custom]: (...args: unknown[]) => {
      const target = captureTarget(args[0]);
      if (!target) return realExec[promisify.custom](...args);
      capture(args[0] as string, target);
      return Promise.resolve({ stdout: '', stderr: '' });
    },
  });
  return { ...actual, exec, default: { ...actual, exec } };
});

vi.mock('../../../src/host/plugins/builtin/computerUse/visionOcr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/plugins/builtin/computerUse/visionOcr')>()),
  findVisionOcrBinary: () => '/opt/neo-test/vision-ocr',
  runVisionOcr: async (_binary: string, imagePath: string) => ({
    ok: true, path: imagePath, fullText: OCR_TEXT, regions: [], imageSize: { width: 1, height: 1 }, languages: ['zh-Hans', 'en-US'],
  }),
}));

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations, applyTelemetryTurnsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { getConfigService } from '../../../src/host/services/core/configService';
import { languages } from '../../../src/renderer/i18n';
import { finalizeSessionTaskStatus } from '../../../src/renderer/utils/sessionTaskStatusFinalize';
import { formatSessionTaskOutput } from '../../../src/renderer/utils/sessionTaskPresentation';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { gateCuaBudget, resetCuaBudget } from '../../../src/host/mcp/cuaTrajectoryBudget';
import { sensitiveStepHandbackResolution } from '../../../src/host/permissions/cuaSensitiveStep';
import { prepareDesktopClose } from '../../../src/host/agent/runtime/desktopSettlement';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { desktopVerification } from '../../../src/shared/i18n/desktopVerification';
import { linesReadBefore } from '../../../src/host/task/desktopVerification';
import { reviewDesktopReceipt } from '../../../src/host/agent/runtime/desktopClose';
import { resolveRunTerminalConclusion, resolveStoredRunTerminalConclusion } from '../../../src/host/task/runTerminalConclusion';
import { failedTaskProgress } from '../../../src/web/routes/failedTaskProgress';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import { parseCronRunDigest } from '../../../src/shared/cronRunDigest';
import { splitCronRunMessage } from '../../../src/shared/cronRunMessage';
import { cronAgentRunHasAlert } from '../../../src/host/cron/cronNormalizers';
import { sanitizePushBody } from '../../../src/host/cron/cronResultDelivery';
import { formatSessionTaskOutcomeNotDone } from '../../../src/shared/constants/sessionCommandCenter';
import { parseStatedEventDecisions } from '../../../src/host/cron/cronEventDecisions';
import { composeExpandedDetailText } from '../../../src/host/services/commandCenter/sessionTaskOutcomeFields';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { resetTaskManager, getTaskManager } from '../../../src/host/task/TaskManager';
import * as foregroundWake from '../../../src/host/services/commandCenter/foregroundWake';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { executeDelegateTask } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { TelemetryCollector, TelemetryStorage } from '../../../src/host/telemetry';
import { LSPServer, lspOwnerIdForSession, releaseLSPWorkspaceOwner } from '../../../src/host/lsp';
import * as workspaceServices from '../../../src/host/agent/orchestrator/workspaceServices';
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { PluginRegistry } from '../../../src/host/plugins/pluginRegistry';
import { COMPUTER_USE_CAPABILITY_ID } from '../../../src/host/plugins/builtin/builtinCapabilityIds';
import { writeBuiltinCapabilityState } from '../../../src/host/plugins/builtin/computerUse/installState';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';

const repo = () => store.sessions as SessionRepository;
const store = vi.hoisted(() => ({ db: undefined as unknown, sessions: undefined as unknown }));
const databaseStub = vi.hoisted(() => () => {
  const repoOf = () => store.sessions as SessionRepository;
  const known: Record<string, unknown> = {
    getDb: () => store.db,
    isReady: true,
    isDegradedMode: () => false,
    getMessageById: (sessionId: string, messageId: string) => repoOf().getMessageById(sessionId, messageId),
    addMessage: (id: string, message: Message) => repoOf().addMessage(id, message),
    getSession: (id: string) => repoOf().getSession(id),
    deleteSession: (id: string) => repoOf().deleteSession(id),
    getMessages: (id: string) => repoOf().getMessages(id),
    listSessions: () => [],
    listMemories: () => [],
    getTodos: () => [],
    getSessionTasks: () => [],
  };
  // The agent loop touches many unrelated persistence helpers; unknown ones are inert.
  return new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : () => undefined) });
});
vi.mock('../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => SESSION_ID,
    getSession: async (id: string) => { const s = repo().getSession(id); return s ? { ...s, messages: repo().getMessages(id) } : null; },
    getMessages: async (id: string) => repo().getMessages(id),
    addMessageToSession: async (id: string, message: Message) => repo().addMessage(id, message),
    updateSession: async (id: string, updates: Partial<Session>) => repo().updateSession(id, updates),
    getSessionMetadata: () => undefined,
    getTodos: async () => [],
    saveTodos: async () => {},
  }),
}));
// This empty capture workspace needs no language servers. Their npm installer
// can keep writing to the temporary data directory after task shutdown.
vi.mock(import('../../../src/host/agent/orchestrator/workspaceServices'), async (original) => ({
  ...await original(),
  initializeLSP: async () => {},
}));
vi.mock('../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({ resolveAgentRouting: async () => null }));
vi.mock('../../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn: async () => {} }));

const SESSION_ID = vi.hoisted(() => 'cu-session');
const SCREEN_PROMPT = '帮我截一下现在的屏幕，看看开着哪些应用';
const BACKGROUND_PROMPT = '在后台帮我截一下现在的屏幕，看看开着哪些应用，好了告诉我';
const REPAIR_STEP_TEXT = 'is not available in the current repair step';
const TERMINAL_TASK_STATUSES = new Set<string>(['completed', 'failed', 'cancelled']);
// 整轮真跑（技能/会话/后台任务装配）在多工人共用的机器上会慢很多：等待与超时放宽，断言不放宽。
const RUN_TIMEOUT_MS = 180_000;
const SETTLE_TIMEOUT_MS = 120_000;

interface SeenRequest { tools: string[]; text: string; issued?: string }

describe('desktop receipt', () => {
  const receipt = { writeId: 'write', readId: 'after', status: 'confirmed' };
  const write = { id: 'write', window: { id: 47, pid: 101 }, before: [] };
  const review = (text: string, visible = text, declaration: string | undefined = text, ids = receipt, values = [text]) =>
    reviewDesktopReceipt({ ...write, observation: { id: 'after', values } }, ids, visible, declaration);
  it('keeps only whole lines that were read before the write', () => {
    const elements = [{ role: 'AXTextArea', value: 'Weekly progress\nIn review.' }, { role: 'AXButton', label: 'Finished' }];
    const before = [
      { toolCallId: 'before', success: true, output: '{}', metadata: { mcpStructuredContent: { elements } } },
      { toolCallId: 'file', success: true, output: '     1\tBudget: 40\n     2\tIs the title centered' },
    ];
    const kept = (reply: string) => linesReadBefore({ ...write, before }, reply);
    const claim = 'The title is centered.';
    expect(kept([claim, '## Weekly progress', claim, '- In review.', 'Budget: 40', 'Please review the document.'].join('\n')))
      .toBe('## Weekly progress\n- In review.\nBudget: 40');
    for (const line of [claim, 'title centered', 'Is the title', 'Finished', 'Finished.', 'Weekly progress is centered', 'Weekly progress: ' + claim]) {
      expect(kept(line), line).toBe('');
    }
    expect(linesReadBefore(write, 'Weekly progress')).toBe('');
  });
  describe('unconfirmed reply', () => {
    const call = (id: string, name: string) => ({ id, name: 'mcp__cua-driver__' + name, arguments: { pid: 101, window_id: 47 } });
    const messages = [
      { role: 'user', content: 'Center the title.' },
      { role: 'assistant', content: '', toolCalls: [call('before', 'get_window_state'), call('write', 'click')] },
      { role: 'tool', content: '', toolResults: [
        { toolCallId: 'before', success: true, output: 'AXTextArea Weekly progress' }, { toolCallId: 'write', success: true, output: 'Clicked' },
      ] },
    ];
    const ctx = { messages, auxiliaryRun: true, control: { forceFinalResponseReason: 'budget' }, turn: { claimDesktopLook: () => false } } as unknown as RuntimeContext;
    const settle = (raw: string, content = raw, modelText?: string, wrapped?: string | null, metadata?: Message['metadata']) => {
      const message = { role: 'assistant', content, metadata } as Message;
      prepareDesktopClose(ctx, raw).settle(message, modelText, wrapped);
      expect(message.metadata?.desktopVerification).toBe('unverified');
      expect(message.contentParts).toEqual([{ type: 'text', text: message.content }]);
      return message.content.replace(new RegExp(Object.values(desktopVerification).map(copy => copy.explanation).join('|'), 'g'), 'WARNING')
        .replace(new RegExp(Object.values(desktopVerification).map(copy => copy.earlier).join('|'), 'g'), 'EARLIER');
    };
    const claim = 'The title is centered.\nPlease review the document.';
    const zhClaim = '标题已居中。\n请查看文档。';
    const outcome = (status: string, reason?: string, extra = {}) => `__NEO_TASK_OUTCOME__${JSON.stringify({ status, reason, ...extra })}`;
    it('keeps host notices, but no other model text whatever outcome is reported', () => {
      expect(settle(claim)).toBe('WARNING');
      expect(settle(claim + '\nWeekly progress\n' + claim)).toBe('WARNING\n\nEARLIER\nWeekly progress');
      expect(settle(claim, 'Notice.\n\n' + claim + '\n\nreport.docx is missing.', claim, 'Notice.\n\n' + claim)).toBe('WARNING\n\nNotice.\n\nreport.docx is missing.');
      // A check that replaced the reply keeps its whole sentence, even when the model's text was a part of it.
      expect(settle('report.docx', 'report.docx could not be found.', 'report.docx', null)).toBe('report.docx could not be found.\n\nWARNING');
      expect(settle('Done\n- notes.md\nReply "continue".', undefined, '')).toBe('WARNING\n\nDone\n- notes.md\nReply "continue".');
      expect(settle(outcome('done') + '\n' + claim)).toBe(outcome('done') + '\nWARNING');
      for (const text of [claim, zhClaim, 'The disk is full.']) {
        for (const status of ['failed', 'partial']) {
          // The marker may carry two more accounts of what was completed: its reason and its report of other work.
          for (const marker of [outcome(status), outcome(status, 'The title is centered, but the footer was not changed'), outcome(status, '标题已居中，但页脚没有改成', { otherWork: text })]) {
            expect(settle(marker + '\n' + text), marker).toBe(outcome(status) + '\nWARNING');
            expect(settle(marker + '\n' + text + '\nWeekly progress'), marker).toBe(outcome(status) + '\nWARNING\n\nEARLIER\nWeekly progress');
          }
        }
        expect(settle(outcome('partial', text, { remainingWork: true }) + '\n' + text)).toBe(outcome('partial', undefined, { remainingWork: true }) + '\nWARNING');
      }
      // A reason the host wrote stays.
      const hostOutcome = { status: 'partial', reason: 'report.docx still has placeholder text' } as const;
      const hostReply = outcome('partial', hostOutcome.reason) + '\nreport.docx is not finished.';
      expect(settle(outcome('done') + '\n' + claim, hostReply, claim, null, { taskOutcome: hostOutcome })).toBe(hostReply + '\n\nWARNING');
    });
    it.each(['failed', 'partial'] as const)('moves a %s status out of a chat reply, which is shown as is', status => {
      const raw = outcome(status, 'The title is centered, but the footer was not changed') + '\n' + claim;
      const message = { role: 'assistant', content: raw } as Message;
      prepareDesktopClose({ ...ctx, auxiliaryRun: undefined } as RuntimeContext, raw).settle(message);
      const { explanation } = desktopVerification.zh;
      expect(message).toMatchObject({ content: explanation, contentParts: [{ type: 'text', text: explanation }],
        metadata: { desktopVerification: 'unverified', taskOutcome: { status } } });
      expect(message.metadata?.taskOutcome).toEqual({ status });
      expect(resolveRunTerminalConclusion([...messages, message] as Message[]))
        .toEqual({ status: 'error', code: 'outcome_not_done', detail: status, desktopVerification: 'unverified' });
    });
    it.each([['en', claim], ['zh', zhClaim], ['no claim', 'The disk is full.']])('keeps what a scheduled run signals, not its wording (%s)', (_name, text) => {
      const folder = mkdtempSync(path.join(tmpdir(), 'cron-reply-'));
      writeFileSync(path.join(folder, 'report.docx'), 'report');
      const sessions = store.sessions;
      const run = (kind: string | undefined, ...input: Parameters<typeof settle>) => {
        store.sessions = { getSession: () => ({ origin: kind && { kind, id: 'job' } }) };
        try { return settle(...input); } finally { store.sessions = sessions; }
      };
      Object.assign(ctx, { sessionId: 'run', workingDirectory: folder });
      const first = text.split('\n')[0];
      // An unfinished run keeps its signal, and its summary says why there is no result.
      for (const raw of [`${text}\n<cron_summary>\n${text}\noutcome: not_done\n</cron_summary>`, `[cron_summary]${text}\noutcome: not_done[/cron_summary]`,
        `${text}\noutcome: not_done`]) {
        const settled = run('cron', raw);
        expect(parseCronRunDigest(settled), raw).toEqual({ summary: 'WARNING', notDone: true, artifacts: [] });
        expect(splitCronRunMessage(settled).map(segment => segment.text), raw).toEqual(['WARNING']);
        expect(settled).not.toContain(first);
      }
      // What decides notification, the next comparison and the event ledger survives. The model's wording does not.
      const snapshot = `<cron_snapshot>${text}</cron_snapshot>`;
      const decision = (id: string, action: string) => `<cron_event_decision id="${id}" action="${action}" rule="${text}">${text}</cron_event_decision>`;
      const reply = [text, 'Weekly progress', `<cron_alert>${text}</cron_alert>`, snapshot, decision('mail-1', 'act'), decision('mail-2', 'ignore'),
        `<cron_summary>\nurgency: can_wait\n${text}\nartifact: ./report.docx\nartifact: ${path.join(folder, 'report.docx')}\nartifact: ghost.docx\n</cron_summary>`].join('\n');
      const watched = run('heartbeat', reply);
      expect(cronAgentRunHasAlert({ notifyWhen: 'new mail' }, { isExternalWatch: false, finalAssistantText: watched })).toBe(true);
      expect(cronAgentRunHasAlert({ urgencyCriteria: 'due today' }, { isExternalWatch: false, finalAssistantText: watched })).toBe(false);
      expect(watched).toContain(snapshot);
      expect(parseStatedEventDecisions(watched)).toEqual([{ eventId: 'mail-1', action: 'act', reason: '' }, { eventId: 'mail-2', action: 'ignore', reason: '' }]);
      expect(parseCronRunDigest(watched)).toEqual({ summary: 'urgency: can_wait\nWARNING', artifacts: ['./report.docx', path.join(folder, 'report.docx')] });
      expect(watched.replace(snapshot, '')).not.toContain(first);
      // Text read before the change may be private. It stays in the reply and never moves into what is sent out.
      expect(splitCronRunMessage(watched).map(({ kind, text: shown }) => [kind, shown]))
        .toEqual([['alert', 'WARNING'], ['summary', 'WARNING'], ['text', 'WARNING\n\nEARLIER\nWeekly progress']]);
      expect(sanitizePushBody(watched)).toBe('WARNING');
      expect(sanitizePushBody(run('cron', `<cron_summary>\nWeekly progress\n</cron_summary>`))).toBe('WARNING');
      // A host reply that replaced the model's text still carried the model's scheduled-run blocks.
      const block = `<cron_summary>\n${text}\n</cron_summary>`;
      expect(run('cron', text + '\n' + block, 'report.docx is missing.\n' + block, text + '\n' + block, null))
        .toBe('<cron_summary>\nWARNING\n</cron_summary>\nreport.docx is missing.\n\nWARNING');
      // Nothing reads these blocks in any other session, so none of them comes back there.
      for (const kind of [undefined, 'manual']) expect(run(kind, reply)).toBe('WARNING\n\nEARLIER\nWeekly progress');
      rmSync(folder, { recursive: true, force: true });
    });
  });
  it.each(['zh', 'en'] as const)('keeps an unconfirmed claim out of a hand-back report (%s)', locale => {
    vi.spyOn(getConfigService(), 'getSettings').mockReturnValue({ ...DEFAULT_SETTINGS, ui: { ...DEFAULT_SETTINGS.ui, language: locale } });
    const claim = locale === 'zh' ? '标题已居中。' : 'The title is centered.';
    const call = (id: string, name: string) => ({ id, name: 'mcp__cua-driver__' + name, arguments: { pid: 101, window_id: 47 } });
    const receipt = sensitiveStepHandbackResolution({ kind: 'password' }, 'done_by_user');
    const messages = [
      { role: 'user', content: 'Sign in, then center the title.' },
      { role: 'assistant', content: '', toolCalls: [call('password', 'click'), call('write', 'click')] },
      { role: 'tool', content: '', toolResults: [
        { toolCallId: 'password', success: true, output: receipt.result, metadata: { ...receipt.metadata, executionStarted: false } },
        { toolCallId: 'write', success: true, output: 'Clicked' },
      ] },
    ] as Message[];
    const ctx = { messages, auxiliaryRun: true, control: { forceFinalResponseReason: 'budget' }, turn: { claimDesktopLook: () => false } } as unknown as RuntimeContext;
    const password = locale === 'zh' ? '密码由你输入，' : 'You entered the password. ';
    const close = (outcome: Record<string, unknown>) => {
      const content = '__NEO_TASK_OUTCOME__' + JSON.stringify(outcome) + '\n' + claim;
      const reply = { role: 'assistant', content } as Message;
      prepareDesktopClose(ctx, content).settle(reply);
      const terminal = resolveBackgroundRunTerminal({ messages: [...messages, reply], finalText: reply.content, artifactCount: 0, workingDirectory: undefined, locale });
      expect(JSON.stringify([terminal, reply])).not.toContain(claim);
      return terminal;
    };
    // The step the user completed is not unfinished work, although the reason that said so is gone.
    for (const outcome of [{ status: 'done', otherWork: claim }, { status: 'partial', reason: password + claim }]) {
      const terminal = close(outcome);
      expect(terminal).toMatchObject({ type: 'task_completed', data: { desktopVerification: 'unverified' } });
      expect(JSON.stringify(terminal)).toContain(desktopVerification[locale].explanation);
    }
    expect(close({ status: 'partial', reason: claim, remainingWork: true })).toMatchObject({ type: 'task_error', data: { desktopVerification: 'unverified' } });
    vi.restoreAllMocks();
  });
  it.each([
    '无法确认标题已居中',
    '标题是否已居中仍待确认',
    '标题居中效果仍待复核',
    'Unsure whether the title is centered',
    'Title alignment to be confirmed',
    '标题可能已居中',
    '标题似乎居中了',
    'The title appears centered',
    'Title centering pending review',
    'Title should be centered now',
    'Cannot confirm Weekly progress is centered',
    '标题的对齐状态未知',
    'Title alignment unknown',
    'Title alignment pending verification',
    '不清楚标题是否居中',
    'Title centering is confirmed would change',
    'The title is centered？',
    '标题居中需确认',
    'Title alignment: ＴＢＤ',
    'Title alignment to   be centered',
    'Title alignment confirmed',
    '标题居中与否难以判断',
    '标题居中情况存疑',
    '看不出标题是否居中',
    'Hard to tell if the title is centered',
    '标题对齐情况如下',
    'Title alignment observed',
    '标题位于页面中央',
    '标题已居中难说',
    '凭判断标题已居中',
    'The title is centered on paper',
    '标题已居中纯属个人推断',
    'Centering is unverifiable',
    'Title alignment is undecided',
    'Alignment is indeterminable',
    '居中情况现在是谜',
    'The big bold first line of my weekly report is centered',
    '这份每周进展文档第一行的大标题现在已居中',
    'Ideally the title is centered',
    '标题之前已居中',
    '标题已居中，正文未变',
    '标题已居中或右对齐',
    'The title is centered or right aligned',
    'The first line of the weekly progress report in this document is centered',
    '标题' + '甲'.repeat(37) + '已居中',
    '标题已左对齐',
    'I doubt the title is centered',
  ])('does not infer status from %s', text => {
    const source = { ...write, observation: { id: 'after', values: [text] } };
    expect(review(text)).toBe('confirmed');
    for (const status of [undefined, 'unconfirmed', 'unknown']) {
      expect(reviewDesktopReceipt(source, { ...receipt, status }, text)).toBe('status');
    }
  });
  it.each([
    ['无法确认标题已居中', '标题已居中'],
    ['标题已居中', '标题左对齐'],
  ])('requires the whole observation and visible statement (%s, %s)', (text, visible) => {
    expect(review(text, visible, '标题已居中')).toBe('statement');
  });
  it('takes one whole element value, never a fragment of one', () => {
    const state = JSON.stringify({ elements: [{ role: 'AXTextArea', value: '无法确认标题已居中' }] }) + '[Image: image/png]';
    expect(review(state, '标题已居中', '标题已居中', receipt, ['无法确认标题已居中', 'Document'])).toBe('statement');
    expect(review(state, 'Weekly progress is centered', 'Weekly progress is centered', receipt,
      ['Untitled — Edited', 'Weekly progress is centered', 'Document', 'Bold'])).toBe('confirmed');
  });
  it('requires the read that followed the last write', () => {
    expect(review('标题已居中', '标题已居中', '标题已居中', { ...receipt, readId: 'before' })).toBe('source');
  });
  it.each(['标题已居中显示', '标题现在是居中的', 'The title is centered', 'The title is now centered', '标题已居中', 'Weekly progress is centered', '12', 'OK'])('accepts %s', text => {
    expect(review(text)).toBe('confirmed');
    expect(review(text, text + (/\p{Script=Han}/u.test(text) ? '。' : '.'))).toBe('confirmed');
    expect(review(text, text, undefined)).toBe('confirmed');
  });
});

describe('Computer Use 的 screenshot / ocr_search：主链与后台任务整轮可加载、可执行', () => {
  let root: string;
  let dataDir: string;
  let workspace: string;
  let db: Database.Database;
  let config: ConfigService;
  let plugins: PluginRegistry;
  let requests: SeenRequest[];
  // Respond only to the registered in-process TextEdit fixture. Never persist grants.
  const live: Message[] = [];
  let driverFixture = false;
  let pendingCall: { match: (request: SeenRequest) => boolean; call: ToolCall } | undefined;
  let mainRun: AgentOrchestrator | undefined;
  let waitForWake: () => Promise<void>;
  let drainRuns: () => Promise<void>;
  let schema: Buffer | undefined;
  const messageRowExists = (id: string): boolean =>
    db.prepare('select 1 as present from messages where id = ?').get(id) !== undefined;
  const sessionShots = (): string[] => {
    const dir = path.join(dataDir, 'tool-screenshots', SESSION_ID);
    return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.png')) : [];
  };
  const addUserMessage = (id: string, content: string): void => {
    repo().addMessage(SESSION_ID, { id, role: 'user', content, timestamp: Date.now() } as Message);
  };
  const callOnce = (match: (request: SeenRequest) => boolean, call: ToolCall): void => {
    pendingCall = { match, call };
  };

  beforeEach(async () => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', '');
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'cu-screenshot-runs-')));
    // 项目目录与数据目录分开：后台任务的写边界不接受「包含数据目录」的项目根
    dataDir = path.join(root, 'data');
    workspace = path.join(root, 'workspace');
    mkdirSync(dataDir);
    mkdirSync(workspace);
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    vi.stubEnv('HOME', root);
    osCapture.commands.length = 0;

    // Reuse only the empty migrated schema. Each run owns its DB, WAL and session.
    const dbPath = path.join(dataDir, 'code-agent.db');
    if (schema) writeFileSync(dbPath, schema);
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    if (!schema) {
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      applySchema(db, logger as never);
      applySessionsMigrations(db, logger as never);
      applyTelemetryTurnsMigrations(db, logger as never);
      applyConversationBranchSchema(db, { backfillLegacy: false });
      schema = db.serialize();
    }
    // Prepared statements must never survive the connection that owns them.
    const storage = new TelemetryStorage(db);
    const collector = new TelemetryCollector(storage);
    vi.spyOn(TelemetryStorage, 'getInstance').mockReturnValue(storage);
    vi.spyOn(TelemetryCollector, 'getInstance').mockReturnValue(collector);
    store.db = db;
    store.sessions = new SessionRepository(db);
    repo().createSession({
      id: SESSION_ID, title: 'Screen', modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      workingDirectory: workspace, createdAt: 1, updatedAt: 1, status: 'idle',
    } as Session);

    requests = [];
    live.length = 0;
    driverFixture = false;
    pendingCall = undefined;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools: ToolDefinition[]) => {
      const request: SeenRequest = { tools: (tools ?? []).map((tool) => tool.name), text: JSON.stringify(messages) };
      requests.push(request);
      if (pendingCall?.match(request)) {
        const { call } = pendingCall;
        pendingCall = undefined;
        request.issued = call.name;
        return { type: 'tool_use', toolCalls: [call], finishReason: 'tool_calls', usage: { inputTokens: 10, outputTokens: 1 } } as never;
      }
      return { type: 'text', content: '好了。', finishReason: 'stop' } as never;
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    resetTaskManager();
    resetSessionCommandCenterForTest();
    // A projected result can still be followed by a foreground reply. Keep its
    // promise so the capture cases cannot delete the session under that writer.
    const wake = vi.fn(foregroundWake.createForegroundWake());
    vi.spyOn(foregroundWake, 'createForegroundWake').mockReturnValue(wake);
    waitForWake = async () => {
      await vi.waitFor(() => expect(wake).toHaveBeenCalled(), { timeout: SETTLE_TIMEOUT_MS });
      await Promise.all(wake.mock.results.map(result => result.value));
      await getTaskManager().whenAgentEventsSettled(SESSION_ID);
    };
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    getTaskManager().initialize({ configService: config, onAgentEvent: (session, event) => {
      if (driverFixture && event.type === 'message') live.push(event.data);
      if (driverFixture && event.type === 'permission_request' && !event.data.resolved && event.data.tool?.startsWith('mcp__cua-driver__')) {
        setImmediate(() => getTaskManager().handlePermissionResponse(session, event.data.id, 'allow'));
      }
    } });

    // A foreground turn starts LSP outside drainWorkspaceServices. Keep the
    // workspace lifecycle, but never install or spawn language servers for TextEdit.
    vi.spyOn(LSPServer.prototype, 'start').mockResolvedValue(undefined);
    const lsp = vi.spyOn(workspaceServices, 'initializeLSP');
    const watcher = vi.spyOn(workspaceServices, 'updateSkillWatcher');
    // TaskManager releases the auxiliary orchestrator before result projection.
    // Keep both the real send promise and its receiver until post-terminal work ends.
    const sends = vi.spyOn(AgentOrchestrator.prototype, 'sendMessage');
    drainRuns = async () => {
      await Promise.all(wake.mock.results.map(result => result.value));
      await Promise.all(sends.mock.results.map(result => result.value));
      const runs = new Set<AgentOrchestrator>(sends.mock.contexts as AgentOrchestrator[]);
      const foreground = getTaskManager().getOrchestrator(SESSION_ID);
      if (foreground) runs.add(foreground);
      for (const run of runs) {
        await run.drainWorkspaceServices();
        await run.drainPostTerminalWork();
      }
      await Promise.all([...lsp.mock.results, ...watcher.mock.results].map(result => result.value));
      await releaseLSPWorkspaceOwner(lspOwnerIdForSession(SESSION_ID), 'session-close');
      mainRun = undefined;
    };

    // 插件页确认安装 = 落安装状态 + PluginRegistry.installBuiltinCapability 激活（同一个入口）
    resetProtocolRegistry();
    resetToolSearchService();
    await writeBuiltinCapabilityState(COMPUTER_USE_CAPABILITY_ID, 'installed', { dataDir });
    plugins = new PluginRegistry();
    expect(await plugins.installBuiltinCapability(COMPUTER_USE_CAPABILITY_ID)).toBe(true);
  }, RUN_TIMEOUT_MS);

  afterEach(async () => {
    const manager = getTaskManager();
    await manager.cancelTask(SESSION_ID);
    // 后台任务收尾（结果投影、完成后叫醒前台那一轮）是悬空的监听链，按可观察的终态等它落地。
    let quietPolls = 0;
    await vi.waitFor(async () => {
      await vi.dynamicImportSettled();
      const tasks = getSessionCommandCenter().list(SESSION_ID);
      const foreground = manager.getOrchestrator(SESSION_ID);
      const quiet = tasks.every((task) => {
        if (!TERMINAL_TASK_STATUSES.has(task.status)) return false;
        if (manager.getBackgroundTaskState(task.id) !== undefined) return false;
        if (!messageRowExists(`session-task-result-${task.id}`)) return false;
        return !(task.stopped || task.status === 'cancelled') || messageRowExists(`background-task-stopped-${task.id}`);
      }) && (!foreground || !foreground.isProcessing());
      quietPolls = quiet ? quietPolls + 1 : 0;
      expect(quietPolls).toBeGreaterThanOrEqual(2);
    }, { timeout: SETTLE_TIMEOUT_MS, interval: 25 });
    await vi.dynamicImportSettled();
    await manager.whenAgentEventsSettled(SESSION_ID);
    await drainRuns();
    await manager.whenAgentEventsSettled(SESSION_ID);
    await plugins.removeBuiltinCapability(COMPUTER_USE_CAPABILITY_ID);
    resetProtocolRegistry();
    resetToolSearchService();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetTaskManager();
    resetBackgroundTaskLedgerForTest();
    await TelemetryCollector.getInstance().dispose();
    vi.restoreAllMocks(); vi.unstubAllEnvs();
    if (driverFixture) bindToolGrantDatabase(null, true);
    db.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }, RUN_TIMEOUT_MS);

  async function runMainTurn(prompt: string): Promise<void> {
    const orchestrator = new AgentOrchestrator({ configService: config, hasApprovalUi: () => false, getHomeDir: () => root, onEvent: event => {
      if (driverFixture && event.type === 'message') live.push(event.data);
      if (driverFixture && event.type === 'permission_request' && !event.data.resolved && event.data.tool?.startsWith('mcp__cua-driver__')) {
        queueMicrotask(() => orchestrator.handlePermissionResponse(event.data.id, 'allow'));
      }
    } });
    mainRun = orchestrator;
    orchestrator.setSessionId(SESSION_ID);
    orchestrator.setWorkingDirectory(workspace, { syncWorkspaceServices: false });
    await orchestrator.sendMessage(prompt, undefined, { mode: 'normal', disableAutoAgent: true });
    await orchestrator.drainWorkspaceServices();
  }

  async function delegate(prompt: string, sourceMessageId: string): Promise<void> {
    const scope = createWorkspaceScope('project-cu', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
    const ctx = {
      sessionId: SESSION_ID, workspace, workspaceScope: scope, sourceMessageId,
      abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
    } as unknown as ToolContext;
    const allow = vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true });
    // delegate_task 工具的真 handler：前台模型「交给后台」走的就是它（主机同轮交接也调它）
    const manager = getTaskManager();
    const launch = vi.spyOn(manager, 'startBackgroundTask');
    const result = await executeDelegateTask({
      title: sourceMessageId === 'text-user' ? 'Center the line' : '看看开着哪些应用',
      short_name: sourceMessageId === 'text-user' ? (getConfigService().getSettings().ui.language === 'en' ? 'Line' : '居中') : '截屏', lane_key: 'screen', submission_key: `screen-${sourceMessageId}`, prompt,
    }, ctx, allow);
    expect(result.ok).toBe(true);
    expect(launch).toHaveBeenCalledTimes(1);
    await launch.mock.results[0].value;
    await manager.whenAgentEventsSettled(SESSION_ID);
  }

  const followUpAfter = (issuedTool: string): SeenRequest | undefined => {
    const issuedAt = requests.findIndex((request) => request.issued === issuedTool);
    return issuedAt < 0 ? undefined : requests.slice(issuedAt + 1).find((request) => request.text.includes('"role":"tool"') || request.text.includes(issuedTool));
  };

  it.each(['unconfirmed zh context', 'background unconfirmed en context', 'missing status en context',
    'structured static follow-up', 'background structured static follow-up', 'structured static partial', 'unknown with read',
    'two-line en', 'background two-line en', 'two-line zh', 'background two-line zh',
    'claim-first en', 'background claim-first en', 'claim-first zh', 'background claim-first zh',
    'background partial zh', 'background partial en', 'background failed zh', 'background failed en', 'partial zh', 'partial en', 'failed zh', 'failed en', 'two-line unread en', 'background two-line unread zh',
    'claim-first old text en', 'background claim-first old text en', 'claim-first old text zh', 'background claim-first old text zh',
    'short follow-up', 'background short follow-up', 'two-line surrounded en', 'background two-line surrounded zh',
    'report wrong receipt', 'background report wrong receipt', 'report follow-up', 'background report follow-up',
    'background missing status zh context', 'unknown status zh context', 'background unknown status en context',
    'doubtful follow-up', 'background doubtful follow-up', 'duplicate zh context', 'direct-close', 'already observed', 'follow-up', 'inconclusive', 'failed write', 'hand-back', 'cancel', 'background', 'background en', 'background follow-up',
    'uncertain context', 'background uncertain context', 'positive context follow-up', 'background positive context follow-up',
    'review zh context', 'background review zh context', 'review en context', 'background review en context',
    'hard zh context', 'background hard zh context', 'observed en context', 'background observed en context',
    'structured follow-up', 'background structured follow-up', 'structured zh context',
    'pending zh context', 'background pending zh context', 'unsure en context', 'background unsure en context',
    'unknown zh context', 'background unknown en context', 'pending en context', 'unsure zh context',
    'suffix context', 'qualified context', 'full zh context', 'full en context', 'repeated success', 'background repeated success', 'title only', 'background title only', 'background wrong receipt',
    'result target', 'conflicting target', 'empty read', 'wrong window', 'failed read', 'unknown', 'bookkeeping', 'forced', 'missing declaration', 'wrong quote', 'wrong receipt'])('TextEdit %s', async scenario => {
    const prompt = 'Center the line in the current TextEdit document, then tell me what you see in that window that confirms it.';
    const bg = scenario.startsWith('background');
    const language = /(?:two-line|claim-first|partial|failed)(?: \w+)* en$/.test(scenario) || scenario === 'background en' || scenario.endsWith(' en context') ? 'en' : 'zh';
    const settings = config.getSettings();
    settings.ui.language = language;
    vi.spyOn(getConfigService(), 'getSettings').mockReturnValue(settings);
    const target = { pid: 101, window_id: 47 };
    const read = 'get_window_state';
    const steps: (ToolCall | string)[] = [];
    const call = (id: string, name: string, args: Record<string, unknown> = target) =>
      steps.push({ id, name: 'mcp__cua-driver__' + name, arguments: args });
    call('before', read);
    call('write', 'click', ['unknown', 'unknown with read', 'result target'].includes(scenario) ? { pid: 101 } : target);
    const titleOnly = scenario.endsWith('title only');
    const seen = scenario.endsWith('wrong receipt') || ['result target', 'already observed', 'missing declaration', 'wrong quote'].includes(scenario);
    const chineseTitle = scenario.endsWith(' zh context') || scenario.endsWith('uncertain context') || scenario.endsWith('positive context follow-up');
    const qualified = scenario.endsWith('context');
    const statements: Record<string, string> = {
      'short follow-up': '12',
      'doubtful follow-up': 'I doubt the title is centered',
      'review zh context': '标题居中效果仍待复核',
      'review en context': 'Title alignment to be confirmed',
      'hard zh context': '标题居中与否难以判断',
      'structured zh context': '标题居中与否难以判断',
      'observed en context': 'Title alignment observed',
      'full zh context': '无法确认标题已居中',
      'full en context': 'Cannot confirm Weekly progress is centered',
      'pending zh context': '标题是否已居中仍待确认',
      'unsure en context': 'Unsure whether the title is centered',
      'unknown zh context': '标题的对齐状态未知',
      'unknown en context': 'Title alignment unknown',
      'pending en context': 'Title alignment pending verification',
      'unsure zh context': '不清楚标题是否居中',
    };
    const confirm = statements[scenario.replace(/^background /, '')] ?? (chineseTitle ? '标题已居中' : 'Weekly progress is centered');
    const status = scenario.includes('missing status') ? '' : scenario.includes('unknown status') ? 'unknown|'
      : qualified && !scenario.includes('duplicate') ? 'unconfirmed|' : 'confirmed|';
    const marker = '<!--neo-look:after|' + status + confirm + '-->';
    const twoLine = scenario.includes('two-line');
    const claimFirst = scenario.includes('claim-first');
    const unsupported = language === 'en' ? 'The title is centered.' : '标题已居中。';
    const report = twoLine ? (language === 'en' ? 'Weekly progress' : '本周进度') : scenario.includes('report ') ? '本周进度\n项目已进入评审阶段。' : '';
    // A report line survives an unverified close only if the window or a file showed it before the click.
    // The old window text may even read like a success. The host says that it predates the change.
    const published = scenario.includes('unread') ? '' : scenario.includes('old text') ? unsupported : report;
    const earlier = language === 'en' ? 'Text read before this change, not its result:' : '以下是操作前读到的原文，不是本次结果：';
    const kept = published && '\n\n' + earlier + '\n' + published;
    const answer = (report ? report + '\n' : '') + confirm + (chineseTitle ? '。' : '.') + '\n' + marker + (scenario.includes('duplicate') ? '\n' + marker : '');
    if (seen || ['conflicting target', 'empty read'].includes(scenario)) call('after', read);
    if (scenario === 'wrong window') call('other', read, { ...target, window_id: 48 });
    if (scenario === 'failed read') call('failed', read);
    if (scenario === 'bookkeeping') {
      call('apps', 'list_apps');
      call('windows', 'list_windows');
      call('end', 'end_session');
    }
    const follow = scenario.endsWith('follow-up');
    const expected = !seen && !['failed write', 'hand-back', 'cancel', 'forced'].includes(scenario);
    if (expected) steps.push('Done.');
    if (follow || qualified || titleOnly || ['inconclusive', 'structured static partial', 'unknown with read'].includes(scenario)) call('after', read);
    const advice = language === 'en' ? 'Please review the document.' : '请查看文档。';
    // Another part of the task did not work. The click itself was still never confirmed, whatever the reason says about it.
    const reason = language === 'en' ? 'The title is centered, but the footer was not changed' : '标题已居中，但页脚没有改成';
    const unfinishedStatus = /^(?:background )?(partial|failed) (?:zh|en)$/.exec(scenario)?.[1];
    const unfinished = unfinishedStatus ? { status: unfinishedStatus, reason } : undefined;
    steps.push(unfinished ? '__NEO_TASK_OUTCOME__' + JSON.stringify(unfinished) + '\n' + unsupported + '\n' + advice
      : claimFirst ? unsupported + '\n' + advice
      : scenario.includes('surrounded') ? unsupported + '\n' + report + '\n' + unsupported + '\n' + advice
      : twoLine ? report + '\n' + unsupported
      : scenario === 'inconclusive' ? 'I cannot confirm.\n<!--neo-look:after|unconfirmed-->'
      : ['structured static partial', 'unknown with read'].includes(scenario) ? answer
      : scenario === 'wrong quote' ? answer.replaceAll(confirm, 'The title is blue')
      : scenario.endsWith('repeated success') ? confirm + '.'
      : titleOnly ? confirm + '.\n<!--neo-look:after|confirmed|Weekly progress-->'
      : scenario.endsWith('wrong receipt') ? answer.replace('after|', 'before|')
      : (seen && scenario !== 'missing declaration') || follow || qualified ? answer : 'I tried to center the line.');
    addUserMessage('text-user', prompt);
    bindToolGrantDatabase(db, true);
    driverFixture = true;
    const expectedIds = steps.flatMap(step => typeof step === 'string' || (scenario === 'hand-back' && step.id === 'write') ? [] : [step.id]);
    const order: string[] = [];
    let atLimit = false;
    const key = SESSION_ID;
    vi.stubEnv('CODE_AGENT_CUA_BUDGET', '1');
    vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', path.join(root, 'fixture.lock'));
    let state = chineseTitle ? '标题左对齐' : 'Weekly progress is left aligned';
    const client = getMCPClient();
    await client.registerInProcessServer({
      name: 'cua-driver',
      listTools: async () => ['get_window_state', 'click', 'list_apps', 'list_windows', 'end_session'].map(name => ({
        name, serverName: 'cua-driver', description: 'TextEdit', inputSchema: { type: 'object' },
      })),
      listResources: async () => [], listPrompts: async () => [], readResource: async () => '', getPrompt: async () => '',
      callTool: async (tool, args, id) => {
        if (id.startsWith('cua-app-target:')) return { toolCallId: id, success: true, output: JSON.stringify({
          apps: [{ pid: 101, name: 'TextEdit', bundle_id: 'com.apple.TextEdit' }],
          windows: [{ ...target, app_name: 'TextEdit' }, { ...target, window_id: 48, app_name: 'TextEdit' }],
        }) };
        order.push([id, tool, args.pid, args.window_id, 'allowed'].join('/'));
        if (id === 'write') atLimit = Boolean(gateCuaBudget('click', key));
        if (id === 'failed' || (scenario === 'failed write' && id === 'write')) return { toolCallId: id, success: false, error: 'Action failed' };
        if (id === 'write') state = scenario.endsWith('uncertain context') ? '无法确认标题已居中'
          : scenario === 'suffix context' ? confirm + ' (unconfirmed)'
          : scenario === 'qualified context' ? 'Cannot confirm:\n' + confirm
          : titleOnly || scenario === 'inconclusive' ? 'Weekly progress' : confirm;
        if (scenario === 'empty read' && id === 'after') return { toolCallId: id, success: true, output: '' };
        if (scenario.includes('structured') && tool === read) {
          // The native driver's shape after MCP flattening: element JSON, image placeholder, structured metadata.
          if (scenario.includes('static')) {
            const value = scenario.endsWith('partial') ? state + ' (pending)' : state;
            const tree = '- [0] AXWindow "TextEdit"\n  - AXStaticText = "' + value + '"';
            return { toolCallId: id, success: true, output: tree,
              metadata: { mcpStructuredContent: { tree_markdown: tree, elements: [{ role: 'AXWindow', label: 'TextEdit' }] } } };
          }
          const content = { snapshot_id: 'snapshot-' + id, screenshot_width: 200, screenshot_height: 100, elements: [
            { element_index: 1, element_token: id + '-1', role: 'AXWindow', label: 'Untitled — Edited' },
            { element_index: 2, element_token: id + '-2', role: 'AXTextArea', label: 'Document', value: state, parent_index: 1 },
            { element_index: 3, element_token: id + '-3', role: 'AXButton', label: 'Bold', parent_index: 1 },
          ] };
          return { toolCallId: id, success: true, output: JSON.stringify(content) + '[Image: image/png]',
            metadata: { mcpStructuredContent: content, cuaScreenshot: { data: Buffer.from('screen-' + id).toString('base64'), mimeType: 'image/png' } } };
        }
        return { toolCallId: id, success: true, output: tool === 'click' ? 'Clicked'
          : (chineseTitle ? '' : 'AXTextArea ') + (published && id === 'before' ? published + '\n' : '') + state,
          ...(scenario === 'result target' ? { metadata: { mcpStructuredContent: target } } : {}),
          ...(scenario === 'conflicting target' && id === 'after' ? { metadata: { mcpStructuredContent: { window_id: 48 } } } : {}),
        };
      },
    });
    const original = ToolExecutor.prototype.execute;
    if (scenario === 'hand-back' || scenario === 'forced') vi.spyOn(ToolExecutor.prototype, 'execute').mockImplementation(async function(this: ToolExecutor, name, args, options) {
      if (options.currentToolCallId === 'write') {
        if (scenario === 'forced') options.forceFinalResponse?.('budget');
        else {
          const receipt = sensitiveStepHandbackResolution({ kind: 'password' }, 'done_by_user');
          return { success: true, output: receipt.result, metadata: receipt.metadata };
        }
      }
      return original.call(this, name, args, options);
    });
    let reminders = 0;
    let guidance = false;
    let calls = 0;
    const count = steps.length - Number(scenario === 'forced');
    vi.mocked(ModelRouter.prototype.inference).mockImplementation(async messages => {
      const request = JSON.stringify(messages);
      reminders = Math.max(reminders, request.split('Look at the same window after').length - 1);
      guidance ||= request.includes('neo-look:after|confirmed|') && request.includes('neo-look:after|unconfirmed');
      if (request.includes('Look at the same window after')) {
        expect(request).toContain('neo-look:readId|confirmed|');
        expect(request).toContain('neo-look:readId|unconfirmed');
        expect(request).toContain('lines copied exactly from what you read before this change');
      }
      if (scenario === 'cancel' && calls === 2) void mainRun?.cancel();
      calls++;
      const step = steps.shift() ?? 'Finished.';
      if (typeof step === 'string') return { type: 'text', content: step, finishReason: 'stop',
        ...(report ? { responsesOutput: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: step }] }] } : {}) } as never;
      return { type: 'tool_use', toolCalls: [step], finishReason: 'tool_calls', usage: { inputTokens: 10, outputTokens: 1 } } as never;
    });
    if (bg) {
      await delegate(prompt, 'text-user');
      await vi.waitFor(() => {
        const id = getSessionCommandCenter().list(SESSION_ID)[0]?.id;
        expect(messageRowExists('session-task-result-' + id)).toBe(true);
        if (!follow && !unfinished) expect(messageRowExists('session-desktop-check-' + id)).toBe(true);
      }, { timeout: SETTLE_TIMEOUT_MS });
      if (unfinished) await waitForWake();
    } else await runMainTurn(prompt);
    await client.disconnect('cua-driver');
    const messages = repo().getMessages(SESSION_ID);
    const result = messages.find(message => message.metadata?.backgroundTaskResult)?.metadata?.backgroundTaskResult;
    const terminal = bg ? result : resolveRunTerminalConclusion(messages);
    const reply = messages.filter(m => m.role === 'assistant' && !m.toolCalls?.length).at(-1);
    console.info('TextEdit', JSON.stringify({ scenario, order, atLimit, reminders, calls, terminal, reply: reply?.content }));
    expect(reminders, 'direct-close reminder count').toBe(Number(expected));
    if (follow || seen || qualified) expect(guidance).toBe(true);
    if (!bg) expect(calls).toBe(count);
    expect(order.map(entry => entry.split('/')[0])).toEqual(expectedIds);
    expect(messages.flatMap(message => message.toolCalls ?? []).some(call => call.name === 'AskUserQuestion')).toBe(false);
    expect(messages.some(message => message.content === 'Done.')).toBe(false);
    if (!bg && scenario !== 'hand-back') expect(atLimit).toBe(true);
    resetCuaBudget(key);
    if (scenario === 'cancel') {
      expect(reply?.content).toBe('[cancelled]');
      expect(terminal).toEqual({ status: 'completed' });
      return;
    }
    if (unfinished && !bg) {
      // Neo did this one itself. The verdict stays not done, and the terminal result still says the click was not confirmed.
      const warning = language === 'en' ? 'Neo could not confirm the result in the original window.' : 'Neo 未能在原窗口中确认操作结果。';
      const runs = [mainRun!.getMessages(), messages].map(transcript => ({
        terminal: resolveRunTerminalConclusion(transcript),
        reply: transcript.filter(m => m.role === 'assistant' && !m.toolCalls?.length).at(-1)?.content,
      }));
      const terminal = await resolveStoredRunTerminalConclusion(SESSION_ID);
      const notice = failedTaskProgress(terminal, 'turn').data;
      console.info('Foreground', JSON.stringify({ scenario, live: runs[0], reloaded: runs[1], notice }));
      const verdict = { status: 'error', code: 'outcome_not_done', detail: unfinished.status, desktopVerification: 'unverified' };
      expect(runs).toEqual([{ terminal: verdict, reply: warning }, { terminal: verdict, reply: warning }]);
      expect(terminal).toEqual(verdict);
      expect(notice).toMatchObject({ phase: 'failed', step: formatSessionTaskOutcomeNotDone(language, 'failed'), desktopVerification: 'unverified' });
      expect(live.at(-1)).toMatchObject({ content: warning, metadata: { desktopVerification: 'unverified' } });
      expect(JSON.stringify([notice, live, messages])).not.toMatch(/标题已居中|页脚|请查看文档|The title is centered|footer|Please review|neo-look|__NEO/);
      return;
    }
    if (unfinished) {
      // The failure keeps its own status, and every surface says that the click was not confirmed.
      const warning = language === 'en' ? 'Neo could not confirm the result in the original window.' : 'Neo 未能在原窗口中确认操作结果。';
      const failure = formatSessionTaskOutcomeNotDone(language, unfinished.status === 'failed' ? 'failed' : 'partial');
      const surfaces = [live, messages].map(transcript => {
        const row = transcript.find(m => m.metadata?.backgroundTaskResult)?.metadata?.backgroundTaskResult;
        const poll: ToolCall = { id: 'status', name: 'task_status', arguments: {}, result: {
          toolCallId: 'status', success: true, output: 'status', metadata: { sessionTask: {
            outcome: 'status', tasks: [{ status: 'running', shortName: result?.shortName }],
          } },
        } };
        const card = finalizeSessionTaskStatus(poll, [{ role: 'assistant', content: '', toolCalls: [poll], id: 'poll', timestamp: 0 }, ...transcript]);
        const last = transcript.filter(m => m.role === 'assistant' && !m.toolCalls?.length).at(-1);
        return { status: row?.status, outcome: row?.outcome, field: row?.desktopVerification, summary: row?.summary,
          card: formatSessionTaskOutput(card.result?.metadata, '', languages[language]),
          reply: last?.content, replyField: last?.metadata?.desktopVerification };
      });
      console.info('Unfinished', JSON.stringify({ scenario, live: surfaces[0], reloaded: surfaces[1] }));
      const surface = { status: 'failed', outcome: { status: unfinished.status }, field: 'unverified', summary: warning + '\n\n' + failure,
        card: language === 'en' ? 'Line — Failed · Unverified' : '居中　失败 · 未核对',
        reply: warning + '\n\n' + failure, replyField: 'unverified' };
      expect(surfaces).toEqual([surface, surface]);
      // The expanded detail, the text handed to the foreground model and the stored rows follow the same rule.
      const task = getSessionCommandCenter().list(SESSION_ID)[0];
      const expanded = composeExpandedDetailText(task);
      console.info('Detail', JSON.stringify({ scenario, expanded, resultText: task.resultText }));
      expect(expanded).toBe(failure + '\n\n' + warning);
      expect(JSON.stringify([task, result, live.map(m => m.content), messages.map(m => m.content)])).not.toMatch(/标题已居中|页脚|请查看文档|The title is centered|footer|Please review|neo-look/);
      return;
    }
    expect(terminal?.status).toBe(scenario === 'failed write' ? 'error' : 'completed');
    const uncertain = !follow && !['result target', 'already observed', 'failed write', 'hand-back'].includes(scenario);
    expect(terminal?.desktopVerification).toBe(uncertain ? 'unverified' : undefined);
    expect(JSON.stringify(reply)).not.toContain('neo-look');
    if (published) {
      expect(bg ? result?.summary : reply?.content).toContain(published);
      if (!bg) {
        expect(reply?.responsesOutput).toBeUndefined();
        expect(mainRun!.getMessages().at(-1)?.responsesOutput).toBeUndefined();
        expect(live.some(message => message.content.includes(published))).toBe(true);
      }
    }
    if (follow || scenario === 'already observed') expect(bg ? result?.summary : reply?.content).toContain(confirm);
    if (!bg && (follow || seen) && !uncertain) {
      expect(reply?.metadata?.desktopEvidence).toEqual({ writeId: 'write', readId: 'after', status: 'confirmed' });
    }
    if (uncertain) {
      expect(reply?.content).not.toContain(confirm);
      expect(result?.summary ?? '').not.toContain(confirm);
      expect(messages.filter(m => m.role === 'assistant').some(m => m.content.includes(confirm))).toBe(false);
    }
    if (qualified || twoLine || claimFirst) {
      for (const transcript of [live, messages]) {
        const replies = transcript.filter(m => m.role === 'assistant' && !m.toolCalls?.length);
        const warning = language === 'en' ? 'Neo could not confirm the result in the original window.' : 'Neo 未能在原窗口中确认操作结果。';
        if (twoLine || claimFirst) expect(JSON.stringify(replies.map(m => m.content.replace(kept, '')))).not.toContain(unsupported);
        expect(replies.at(-1)).toMatchObject({
          content: warning + kept,
          metadata: { desktopVerification: 'unverified' },
        });
        expect(replies.at(-1)?.metadata?.desktopEvidence).toBeUndefined();
        expect(replies.map(m => m.content).join('')).not.toContain(confirm);
        if (!bg) {
          const conclusion = resolveRunTerminalConclusion(transcript === live ? mainRun!.getMessages() : messages);
          expect(conclusion).toMatchObject({ status: 'completed', desktopVerification: 'unverified' });
          const card = formatSessionTaskOutput({ sessionTask: {
            outcome: 'status', tasks: [{ ...conclusion, shortName: language === 'en' ? 'Line' : '居中' }],
          } }, '', languages[language]);
          expect(card).toContain(language === 'en' ? 'Unverified' : '未核对');
          expect(card).not.toMatch(/neo-look|cua-driver|task_status|AXText|__NEO|[*/#]/);
          console.info('Rendered', language, card, replies.at(-1)?.content);
        }
        if (bg) expect(transcript.find(m => m.metadata?.backgroundTaskResult)?.metadata?.backgroundTaskResult)
          .toMatchObject({ status: 'completed', desktopVerification: 'unverified', summary: replies.at(-1)?.content });
        expect(replies.map(m => m.content).join('')).not.toMatch(claimFirst ? /neo-look/ : /neo-look|标题已居中|Weekly progress is centered/);
      }
    }
    if (bg && uncertain) {
      const poll: ToolCall = { id: 'status', name: 'task_status', arguments: {}, result: {
        toolCallId: 'status', success: true, output: 'status', metadata: { sessionTask: {
          outcome: 'status', tasks: [{ status: 'running', shortName: result?.shortName }],
        } },
      } };
      const row: Message = { role: 'assistant', content: '', toolCalls: [poll], id: 'poll', timestamp: 0 };
      const card = finalizeSessionTaskStatus(poll, [row, ...messages]);
      const text = formatSessionTaskOutput(card.result?.metadata, '', languages[language]);
      expect(text).toContain(language === 'en' ? 'Unverified' : '未核对');
      expect(result?.summary).toContain(language === 'en' ? 'could not confirm' : '未能在原窗口');
      expect(text).not.toContain(confirm);
      expect(text + result?.summary).not.toMatch(/neo-look|cua-driver|task_status|AXText|__NEO|[*/#]/);
      const liveCard = finalizeSessionTaskStatus(poll, [row, ...live]);
      expect(formatSessionTaskOutput(liveCard.result?.metadata, '', languages[language])).toEqual(text);
      const warning = language === 'en' ? 'Neo could not confirm the result in the original window.' : 'Neo 未能在原窗口中确认操作结果。';
      expect(reply?.content).toBe(warning + kept);
      expect(live.some(message => message.content === reply?.content)).toBe(true);
      console.info('Rendered', language, text, reply?.content);
    }
    if (uncertain) expect(bg ? result?.summary : reply?.content).toMatch(/未能在原窗口|could not confirm/);
  }, RUN_TIMEOUT_MS);

  it('主链：模型直接调还没加载的 screenshot → 当轮自愈加载并执行，截图落进会话目录', async () => {
    const prompt = '看看现在开着哪些应用，列给我';
    addUserMessage('user-main', prompt);
    callOnce((request) => request.text.includes(prompt), { id: 'shot-main', name: 'screenshot', arguments: {} });

    await runMainTurn(prompt);

    const issued = requests.find((request) => request.issued === 'screenshot');
    expect(issued).toBeDefined();
    expect(issued?.tools).not.toContain('screenshot'); // 本轮没预载：调用确实走「工具未加载」那一支
    const followUp = followUpAfter('screenshot');
    expect(followUp?.text).not.toContain(REPAIR_STEP_TEXT);
    expect(followUp?.text).toContain('Screenshot captured successfully');
    expect(osCapture.commands).toHaveLength(1);
    expect(sessionShots()).toHaveLength(1);
  }, RUN_TIMEOUT_MS);

  it('主链：「帮我截一下现在的屏幕，看看开着哪些应用」→ 截屏意图预载 screenshot 进工具表并执行', async () => {
    addUserMessage('user-screen', SCREEN_PROMPT);
    callOnce((request) => request.text.includes(SCREEN_PROMPT), { id: 'shot-screen', name: 'screenshot', arguments: {} });

    await runMainTurn(SCREEN_PROMPT);

    const issued = requests.find((request) => request.issued === 'screenshot');
    expect(issued).toBeDefined();
    expect(issued?.tools).toContain('screenshot');
    expect(followUpAfter('screenshot')?.text).toContain('Screenshot captured successfully');
    expect(sessionShots()).toHaveLength(1);
  }, RUN_TIMEOUT_MS);

  it('后台：delegate_task 交出去的后台任务把 screenshot 留在工具表里并执行，截图落进同一会话目录', async () => {
    addUserMessage('user-bg', BACKGROUND_PROMPT);
    const plan = '截一下现在的屏幕，列出当前开着的应用，完成后汇报。';
    callOnce((request) => request.text.includes(plan), { id: 'shot-bg', name: 'screenshot', arguments: {} });

    await delegate(plan, 'user-bg');
    await vi.waitFor(() => {
      expect(followUpAfter('screenshot')?.text).toContain('Screenshot captured successfully');
    }, { timeout: SETTLE_TIMEOUT_MS, interval: 50 });

    const [task] = getSessionCommandCenter().list(SESSION_ID);
    expect(task?.prompt).toContain(plan);
    const issued = requests.find((request) => request.issued === 'screenshot');
    // 后台 run 带着多 agent / 指挥台工具禁用表，工具表照样留着 screenshot
    expect(issued?.tools).toContain('screenshot');
    expect(issued?.tools).not.toContain('delegate_task');
    expect(followUpAfter('screenshot')?.text).not.toContain(REPAIR_STEP_TEXT);
    expect(sessionShots()).toHaveLength(1);
  }, RUN_TIMEOUT_MS);

  it.each([
    { kind: 'invented path', sendPath: true, keep: false },
    { kind: 'omitted path', sendPath: false, keep: false },
    { kind: 'explicit path', sendPath: true, keep: true },
    { kind: 'negated save', sendPath: true, keep: false },
    { kind: 'English analysis', sendPath: true, keep: false },
    { kind: 'English negation', sendPath: true, keep: false },
  ])('routes a delegated screenshot with $kind and cleans up only managed captures', async ({ kind, sendPath, keep }) => {
    const outputPath = path.join(workspace, 'saved-screen.png');
    const prompts: Record<string, string> = {
      'explicit path': `截一下现在的屏幕，保存到 ${outputPath}`,
      'negated save': `${SCREEN_PROMPT}，不要保存到 ${outputPath}`,
      'English analysis': 'Take a screenshot and write a short note in English about the open apps.',
      'English negation': `Take a screenshot, but don’t save it to ${outputPath}.`,
    };
    const prompt = prompts[kind] ?? SCREEN_PROMPT;
    addUserMessage('user-capture', prompt);
    // The generated plan mentions a path even when the original request doesn't.
    const plan = `截一下现在的屏幕，保存到 ${outputPath}，列出开着的应用。`;
    callOnce((request) => request.text.includes(plan), {
      id: 'delegated-capture', name: 'screenshot', arguments: sendPath ? { outputPath } : {},
    });

    await delegate(plan, 'user-capture');
    await vi.waitFor(() => {
      expect(followUpAfter('screenshot')?.text).toContain('Screenshot captured successfully');
      const [task] = getSessionCommandCenter().list(SESSION_ID);
      expect(task?.status).toBe('completed');
      expect(messageRowExists(`session-task-result-${task?.id}`)).toBe(true);
    }, { timeout: SETTLE_TIMEOUT_MS, interval: 50 });

    expect(requests.find((request) => request.issued === 'screenshot')?.text).toContain('Omit outputPath unless');
    expect(osCapture.commands).toHaveLength(1);
    expect(readdirSync(workspace).filter((file) => file.endsWith('.png'))).toEqual(keep ? ['saved-screen.png'] : []);
    expect(sessionShots()).toHaveLength(keep ? 0 : 1);
    const capturePath = keep ? outputPath : path.join(dataDir, 'tool-screenshots', SESSION_ID, sessionShots()[0]);
    expect(osCapture.commands[0]).toContain(capturePath);

    const [task] = getSessionCommandCenter().list(SESSION_ID);
    const result = repo().getMessageById(SESSION_ID, `session-task-result-${task.id}`);
    expect(result?.metadata?.backgroundTaskResult?.artifacts).toContainEqual(expect.objectContaining({
      path: capturePath, kind: 'image', role: 'deliverable',
    }));

    await waitForWake();
    const { SessionManager } = await vi.importActual<typeof import('../../../src/host/services/infra/sessionManager')>(
      '../../../src/host/services/infra/sessionManager',
    );
    const sessionManager = new SessionManager();
    try {
      await sessionManager.deleteSession(SESSION_ID);
      expect(repo().getSession(SESSION_ID)).toBeFalsy();
      expect(existsSync(path.join(dataDir, 'tool-screenshots', SESSION_ID))).toBe(false);
      expect(existsSync(outputPath)).toBe(keep);
    } finally {
      await sessionManager.dispose();
    }
  }, RUN_TIMEOUT_MS);

  it('后台：同类的 ocr_search 被模型直接调用 → 后台任务当轮加载并由插件 handler 执行', async () => {
    const image = path.join(workspace, 'apps.png');
    writeFileSync(image, osCapture.png);
    const request = '在后台识别一下这张图片里的文字，好了告诉我';
    addUserMessage('user-ocr', request);
    const plan = `识别这张图片里的文字：${image}`;
    callOnce((seen) => seen.text.includes(plan), { id: 'ocr-bg', name: 'ocr_search', arguments: { imagePath: image } });

    await delegate(plan, 'user-ocr');
    await vi.waitFor(() => expect(followUpAfter('ocr_search')).toBeDefined(), { timeout: SETTLE_TIMEOUT_MS, interval: 50 });

    const issued = requests.find((seen) => seen.issued === 'ocr_search');
    expect(issued).toBeDefined();
    expect(issued?.tools).not.toContain('ocr_search'); // 没预载：走的是「工具未加载」自愈那一支
    const followUp = followUpAfter('ocr_search')?.text ?? '';
    expect(followUp).not.toContain(REPAIR_STEP_TEXT);
    // 插件 handler 真执行了：macOS 上拿到 vision-ocr 的识别结果；其他平台是 handler 自己的平台提示
    expect(followUp).toContain(process.platform === 'darwin' ? OCR_TEXT : '仅支持 macOS');
  }, RUN_TIMEOUT_MS);
});
