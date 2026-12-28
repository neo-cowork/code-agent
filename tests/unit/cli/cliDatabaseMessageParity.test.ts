import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { AgentEvent, GoalGateVerificationCard, Message, Session } from '../../../src/shared/contract';
import { isGoalNoticeMessage } from '../../../src/shared/contract/message';
import { GoalNoticeJournal } from '../../../src/host/agent/runtime/goalNoticeJournal';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { CLIDatabaseService } from '../../../src/cli/database';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { ConversationBranchRepository } from '../../../src/host/services/core/repositories/ConversationBranchRepository';

const session: Session = {
  id: 'sess-parity',
  title: 'CLI/core message parity',
  modelConfig: { provider: 'zhipu', model: 'glm-5' },
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
} as Session;

const inlineAttachmentBlock = [
  '<attachment name="legacy-inline.xlsx" category="excel">',
  'inline attachment payload',
  '</attachment>',
].join('\n');

const visibleContent = [
  'Visible answer',
  '',
  '```chart',
  '{"title":"Revenue","data":[1,2,3]}',
  '```',
].join('\n');

const richMessage: Message = {
  id: 'msg-rich',
  role: 'assistant',
  content: `${inlineAttachmentBlock}\n\n${visibleContent}`,
  timestamp: 1_700_000_000_100,
  thinking: 'Check every persisted field before answering.',
  contentParts: [
    { type: 'text', text: 'Visible answer' },
    { type: 'tool_call', toolCallId: 'call-chart' },
  ],
  attachments: [
    {
      id: 'image-1',
      type: 'image',
      category: 'image',
      name: 'preview.png',
      size: 24,
      mimeType: 'image/png',
      data: 'data:image/png;base64,c21hbGw=',
      thumbnail: 'data:image/png;base64,dGh1bWI=',
      metadata: { source: 'clipboard', transcriptionState: 'ready' },
    },
    {
      id: 'sheet-1',
      type: 'file',
      category: 'excel',
      name: 'report.xlsx',
      size: 128,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      data: 'Sheet1\nA,B\n1,2',
      path: '/tmp/report.xlsx',
      sheetCount: 1,
      rowCount: 2,
      sheetsJson: '{"Sheet1":[["A","B"],[1,2]]}',
      metadata: { source: 'upload', materializationState: 'ready' },
    },
  ],
  metadata: {
    turnQuality: {
      memory: { mode: 'off', blocks: [] },
      strategy: { provider: 'zhipu', model: 'glm-5' },
      score: { score: 100, max: 100, grade: 'excellent', breakdown: [] },
      capabilities: {
        agentId: 'default',
        agentName: 'Default',
        requestedAgentId: 'default',
      },
    },
  },
};

function expectRichProjection(message: Message | undefined): void {
  expect(message).toBeDefined();
  expect(message).toMatchObject({
    id: richMessage.id,
    role: 'assistant',
    content: visibleContent,
    thinking: richMessage.thinking,
    contentParts: richMessage.contentParts,
    metadata: richMessage.metadata,
    attachments: richMessage.attachments,
  });
  expect(message?.content).not.toContain('<attachment');
  expect(message?.artifacts).toEqual([
    expect.objectContaining({
      type: 'chart',
      title: 'Revenue',
      content: '{"title":"Revenue","data":[1,2,3]}',
    }),
  ]);
}

describe('CLIDatabaseService/core DatabaseService message parity', () => {
  let tmpDir: string;
  let prevDataDir: string | undefined;
  let cliDb: CLIDatabaseService;
  let coreDb: DatabaseService | undefined;

  beforeEach(async () => {
    prevDataDir = process.env.CODE_AGENT_DATA_DIR;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-db-message-parity-'));
    process.env.CODE_AGENT_DATA_DIR = tmpDir;
    cliDb = new CLIDatabaseService();
    await cliDb.initialize();
    cliDb.createSession(session);
  });

  afterEach(() => {
    try { coreDb?.close(); } catch { /* noop */ }
    try { cliDb.close(); } catch { /* noop */ }
    if (prevDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('CLI 写入全字段消息后，CLI 与 core 从同一 sqlite 文件读回一致', async () => {
    cliDb.addMessage(session.id, richMessage);

    expectRichProjection(cliDb.getMessages(session.id).find((message) => message.id === richMessage.id));

    coreDb = new DatabaseService();
    const coreConnection = new Database(path.join(tmpDir, 'code-agent.db'));
    Object.assign(coreDb as unknown as Record<string, unknown>, {
      db: coreConnection,
      sessionRepo: new SessionRepository(coreConnection),
    });

    expectRichProjection(coreDb.getMessages(session.id).find((message) => message.id === richMessage.id));
  });

  it.each([
    { status: 'not_run', commandRan: false, keepReason: true },
    { status: 'not_run', commandRan: true, keepReason: false },
    { status: 'failed', commandRan: true, keepReason: false },
    { status: 'passed', commandRan: true, keepReason: true },
  ] as const)('reloads one $status goal receipt from SQLite (command: $commandRan)', async ({ status, commandRan, keepReason }) => {
    const opening = '/goal Summarize the weekly report';
    const emitted: AgentEvent[] = [];
    const journal = new GoalNoticeJournal({
      goal: 'Summarize the weekly report',
      visible: true,
      resumed: false,
      resumedElapsedMs: undefined,
      messages: [{ id: 'user-weekly', role: 'user', content: opening, timestamp: 1_700_000_000_000 }],
      persist: (message) => Promise.resolve(cliDb.addMessage(session.id, message)).then(() => undefined),
      emit: (event) => { emitted.push(event); },
    });
    const card: GoalGateVerificationCard = {
      status, requiredStatus: status, summary: 'Internal check output',
      counts: { passed: 0, failed: 0, notRun: 0, total: 0 },
      evidenceRefIds: ['evidence_568c5052'], skippedChecks: [],
      commands: commandRan ? [{ id: 'test', command: 'test -s report.md', kind: 'test', reason: 'verify', required: true, pass: status === 'passed' }] : [],
    };
    await journal.open(opening);
    journal.observe({ type: 'goal_gate', data: { gate: 1, pass: status === 'passed', verificationCard: card } });
    // A terminal gate verdict can follow the evidence event without its own card.
    journal.observe({ type: 'goal_gate', data: { gate: 1, pass: false } });
    const complete = {
      type: 'goal_complete',
      data: { status: 'met', turns: 2, tokensUsed: 12, degraded: true, degradedReason: 'Needs a date' },
    } as const;
    journal.observe(complete);
    journal.observe(complete);
    await journal.settle();

    const connection = new Database(path.join(tmpDir, 'code-agent.db'), { readonly: true });
    try {
      const rows = new SessionRepository(connection).getMessages(session.id);
      // The start card and one receipt: the second completion event adds nothing.
      expect(rows.map((row) => row.metadata?.goalNotice?.kind)).toEqual(['start', 'met']);
      const [row] = rows.filter((candidate) => candidate.metadata?.goalNotice?.kind === 'met');
      expect(row).toMatchObject({ role: 'system', content: '' });
      expect(row.isMeta).toBeUndefined();
      expect(row.source).toBeUndefined();
      expect(isGoalNoticeMessage(row)).toBe(true);
      expect(projectInferenceHistory(rows)).toEqual([]);
      expect(row.metadata?.goalNotice).toMatchObject({
        kind: 'met', goal: 'Summarize the weekly report', degraded: true, verificationCard: { status },
      });
      expect(row.metadata?.goalNotice?.degradedReason).toBe(keepReason ? 'Needs a date' : undefined);
      expect(JSON.stringify(row.metadata)).not.toMatch(/evidence_|Internal check output|test -s report.md/);
      const live = emitted.filter((event) => event.type === 'message');
      expect(live).toEqual([{
        type: 'message',
        data: expect.objectContaining({ id: row.id, content: '', metadata: row.metadata }),
      }]);
    } finally {
      connection.close();
    }
  });

  it('getRecentMessages 与 getTranscriptAround 使用同一完整消息投影', () => {
    cliDb.addMessage(session.id, richMessage);

    expectRichProjection(cliDb.getRecentMessages(session.id, 10).find((message) => message.id === richMessage.id));
    expectRichProjection(cliDb.getTranscriptAround(richMessage.id)?.messages.find(({ matched }) => matched)?.message);
  });

  it('filters archived and soft-deleted sessions from both searches and direct transcript lookup', () => {
    cliDb.addMessage(session.id, richMessage);
    const options = { liveSessionsOnly: true };
    const query = 'Visible answer';
    const searchHits = () => [
      cliDb.searchSessionMessagesFts(query, options).map(({ messageId }) => messageId),
      cliDb.searchTranscriptFts(query, options).map(({ messageId }) => messageId),
    ];

    expect(searchHits()).toEqual([[richMessage.id], [richMessage.id]]);
    cliDb.updateSession(session.id, { status: 'archived' });
    expect(searchHits()).toEqual([[], []]);
    expect(cliDb.getTranscriptAround(richMessage.id, options)).toBeNull();
    cliDb.updateSession(session.id, { status: 'idle' });
    expect(searchHits()).toEqual([[richMessage.id], [richMessage.id]]);
    expect(cliDb.getTranscriptAround(richMessage.id, options)?.sessionId).toBe(session.id);

    cliDb.getDb()!.prepare('UPDATE sessions SET is_deleted = 1 WHERE id = ?').run(session.id);
    expect(searchHits()).toEqual([[], []]);
    expect(cliDb.getTranscriptAround(richMessage.id, options)).toBeNull();
  });

  it('skips a conversation with role material reads for every other conversation', () => {
    cliDb.addMessage(session.id, richMessage);
    cliDb.addMessage(session.id, {
      id: 'msg-material', role: 'assistant', content: '', timestamp: 1_700_000_000_050,
      toolCalls: [{ id: 'read-1', name: 'MemoryRead', arguments: { scope: 'materials', filename: 'index' } }],
    });
    const found = (skipMaterialSessionsExcept?: string) => {
      const options = { liveSessionsOnly: true, skipMaterialSessionsExcept };
      return [
        cliDb.searchSessionMessagesFts('Visible answer', options).length,
        cliDb.searchTranscriptFts('Visible answer', options).length,
        cliDb.getTranscriptAround(richMessage.id, options) ? 1 : 0,
      ];
    };
    expect(found('another-chat')).toEqual([0, 0, 0]);
    expect(found('')).toEqual([0, 0, 0]);
    expect(found(session.id)).toEqual([1, 1, 1]);
    expect(found()).toEqual([1, 1, 1]);
  });

  it('兼容历史仅含 7 个基础字段的 attachments JSON', () => {
    const legacyAttachment = {
      id: 'legacy-1',
      type: 'file',
      category: 'text',
      name: 'legacy.txt',
      size: 12,
      mimeType: 'text/plain',
      path: '/tmp/legacy.txt',
    };
    cliDb.addMessage(session.id, {
      id: 'msg-legacy',
      role: 'user',
      content: 'legacy attachment',
      timestamp: 1_700_000_000_200,
    });
    cliDb.getDb()!
      .prepare('UPDATE messages SET attachments = ? WHERE id = ?')
      .run(JSON.stringify([legacyAttachment]), 'msg-legacy');

    const message = cliDb.getMessages(session.id).find(({ id }) => id === 'msg-legacy');
    expect(message?.attachments).toEqual([legacyAttachment]);
    expect(message?.attachments?.[0]?.data).toBeUndefined();
    expect(message?.attachments?.[0]?.metadata).toBeUndefined();
  });

  it('CLI append 与 update 都经不可变会话账本', () => {
    cliDb.addMessage(session.id, {
      id: 'cli-ledger-message',
      role: 'assistant',
      content: 'before',
      timestamp: 1_700_000_000_300,
    });
    cliDb.updateMessageForSession(session.id, 'cli-ledger-message', { content: 'after' });

    const replay = new ConversationBranchRepository(cliDb.getDb()!).replay(
      session.id,
      { ownerUserId: null, projectId: null },
    );
    expect(replay.messages.map((message) => message.message.content)).toEqual(['after']);
    expect(cliDb.getDb()!.prepare(`
      SELECT event_type
      FROM conversation_branch_events
      ORDER BY sequence ASC
    `).all()).toEqual([
      { event_type: 'append' },
      { event_type: 'message_revision' },
    ]);
  });

  it('手动压缩替换经过账本，关闭重开后仍加载摘要与保留尾部', async () => {
    const old: Message = { id: 'old-context', role: 'assistant', content: 'Long background. '.repeat(100), timestamp: 10 };
    const recent: Message = { id: 'recent', role: 'user', content: 'Continue.', timestamp: 20 };
    cliDb.addMessage(session.id, old);
    cliDb.addMessage(session.id, recent);
    const summary: Message = {
      id: 'manual-summary', role: 'system', content: 'Condensed background.', timestamp: 19,
      compaction: {
        type: 'compaction', content: 'Condensed background.', timestamp: 30,
        compactedMessageCount: 1, compactedTokenCount: 100, source: 'manual_current',
      },
    };
    cliDb.replaceMessages(session.id, [summary, recent]);
    cliDb.close();
    cliDb = new CLIDatabaseService();
    await cliDb.initialize();
    const loaded = cliDb.getMessagesForLoad(session.id, 100);
    expect(loaded.map((message) => message.id)).toEqual(['manual-summary', 'recent']);
    expect(loaded[0].compaction).toMatchObject({ source: 'manual_current', compactedMessageCount: 1 });
  });

});
