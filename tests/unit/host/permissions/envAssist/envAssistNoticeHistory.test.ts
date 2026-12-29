// Evidence class: hermetic-protocol (production card publisher, production history projections, in-memory SQLite).
// 2026-12-26 Dev-slot run, item ② (English interface): the run resumed after the grant and the model answered
// 「收到，这条只是会话元数据和失败日志，没有新任务。」 before listing the reminder. The request it answered was
// the request, the tool call, the receipt of the replayed call, then the card row as an empty assistant turn, then
// the reminder that ends every request. The card only draws something on screen: the rows a model sees again must
// not contain it, so that request ends with the receipt like the request of a run that never parked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { AgentEvent, Message, ToolResult } from '../../../../../src/shared/contract';
import { isEnvAssistNoticeMessage, isGoalNoticeMessage } from '../../../../../src/shared/contract/message';
import { projectInferenceHistory, projectResumeHistory } from '../../../../../src/host/context/inferenceHistory';
import { publishEnvAssistToolNotice, resolveEnvAssistNotice } from '../../../../../src/host/permissions/envAssist/toolNotice';
import { applyTestSessionSchema } from '../../../../utils/applyTestSessionSchema';

vi.unmock('better-sqlite3');

let db: Database.Database;
const { broadcast, armResume } = vi.hoisted(() => ({ broadcast: vi.fn(), armResume: vi.fn() }));

function cardRows(sessionId: string): Message[] {
  const rows = db.prepare("SELECT id, timestamp, metadata FROM messages WHERE session_id = ? AND id LIKE 'env-assist:%' ORDER BY timestamp")
    .all(sessionId) as Array<{ id: string; timestamp: number; metadata: string }>;
  return rows.map(({ metadata, ...row }) => ({ ...row, role: 'assistant', content: '', metadata: JSON.parse(metadata) as Message['metadata'] }));
}

vi.mock('../../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => db }),
}));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => cardRows(sessionId),
    addMessageToSession: async (sessionId: string, message: Message) => {
      db.prepare(`INSERT INTO messages (id, session_id, role, content, timestamp, metadata) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET metadata = excluded.metadata, timestamp = excluded.timestamp`)
        .run(message.id, sessionId, message.role, message.content, message.timestamp, JSON.stringify(message.metadata));
    },
  }),
}));
vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: broadcast }));
vi.mock('../../../../../src/host/runtime/envResumeWaiter', () => ({ armEnvResumeOnSessionReturn: armResume }));
vi.mock('../../../../../src/host/app/applicationRunRegistry', () => ({ getApplicationRunRegistry: () => ({}) }));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true }));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  // Not answered yet: EventKit 0, Apple events -1744.
  resolveShellBridgeClientFromEnv: () => ({ post: async (path: string) => (path === '/v1/passive/calendar' ? { status: 0 } : { code: -1744 }) }),
}));

const SESSION = 's1', RUN = 'run-1', SOURCE = 'u1', CALL = 'call-1';
const ASKED = 1_797_000_000_000;
// The card is written while the tool call waits; the receipt is written by the call that ran again after the grant.
const CARD_AT = ASKED + 2_000, RECEIPT_AT = ASKED + 60_000;
const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);

// The rows of the Dev-slot run as the session stores them, oldest first.
function storedRows(): Message[] {
  const rows: Message[] = [
    { id: SOURCE, role: 'user', content: '看下「Neo E2E 专属提醒列表」里的提醒', timestamp: ASKED },
    {
      id: 'a1', role: 'assistant', content: '', timestamp: ASKED + 1_000, effortLevel: 'high',
      toolCalls: [{ id: CALL, name: 'reminders', arguments: { action: 'list_reminders', list: 'Neo E2E 专属提醒列表' } }],
    },
    ...cardRows(SESSION),
    {
      id: 't1', role: 'tool', content: '', timestamp: RECEIPT_AT,
      toolResults: [{ toolCallId: CALL, success: true, output: 'Reminders (1):\n- [Neo E2E 专属提醒列表] S4测试提醒 | No reminder time' }],
    },
  ];
  return rows.sort((a, b) => a.timestamp - b.timestamp);
}

/** The card the production publisher writes for the parked read, as the session stores it. */
async function publishCard(): Promise<Message> {
  const result: Pick<ToolResult, 'success' | 'error' | 'output' | 'metadata'> = {
    success: false, error: 'native denial', metadata: { code: 'not_authorized' },
  };
  const events: AgentEvent[] = [];
  const notice = await publishEnvAssistToolNotice({
    toolName: 'reminders', result, sessionId: SESSION, runId: RUN, parkedToolCallId: CALL,
    onEvent: (event) => events.push(event),
  });
  expect(notice, 'a permission card is shown').not.toBeNull();
  expect(events.map((event) => event.type)).toEqual(['env_assist_notice', 'message']);
  const [card] = cardRows(SESSION);
  expect(card, 'the card is stored with the session').toBeDefined();
  return card;
}

beforeEach(() => {
  db = new Database(':memory:');
  applyTestSessionSchema(db);
  db.prepare(`INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
    VALUES ('${SESSION}', 'Reminders', 'test', 'test', 1, 1)`).run();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(CARD_AT);
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
});

describe('environment card rows and the history a model sees again', () => {
  it('knows the row the production publisher writes, and nothing else', async () => {
    const card = await publishCard();
    expect(card).toMatchObject({ role: 'assistant', content: '', metadata: { envAssist: { phase: 'needs_user' } } });

    expect(isEnvAssistNoticeMessage(card)).toBe(true);
    expect(isEnvAssistNoticeMessage({ id: 'a2', role: 'assistant' })).toBe(false);
    expect(isEnvAssistNoticeMessage({ id: 't1', role: 'tool' })).toBe(false);
    expect(isEnvAssistNoticeMessage({ id: SOURCE, role: 'user' })).toBe(false);
    // A goal card stays what it was: recognised by its own rule, not by this one.
    expect(isEnvAssistNoticeMessage({ id: 'goal-start:u1', role: 'assistant' })).toBe(false);
    expect(isGoalNoticeMessage({ metadata: { goalNotice: { kind: 'start', goal: '把项目周报整理成三条要点' } } })).toBe(true);
  });

  it('a run that resumes after the grant is installed without the card row: the request ends with the receipt', async () => {
    const { id: cardId } = await publishCard();
    const rows = storedRows();
    // Storage keeps the card: the interface still shows it in the session.
    expect(ids(rows)).toEqual([SOURCE, 'a1', cardId, 't1']);

    const { source, inferenceMessages } = projectResumeHistory(rows, SOURCE, RUN);

    expect(source.id).toBe(SOURCE);
    expect(ids(inferenceMessages)).toEqual([SOURCE, 'a1', 't1']);
    expect(inferenceMessages.some(isEnvAssistNoticeMessage)).toBe(false);
    // Every assistant row the model sees again calls a tool or says something.
    for (const row of inferenceMessages) {
      if (row.role === 'assistant') expect(Boolean(row.toolCalls?.length) || row.content.trim() !== '').toBe(true);
    }
    // What follows the receipt is the reminder that ends every request, as in a run that never parked.
    expect(inferenceMessages.at(-1)).toMatchObject({ id: 't1', role: 'tool', toolResults: [{ toolCallId: CALL, success: true }] });
  });

  it('the same card after the grant (resolved) is left out the same way', async () => {
    const published = await publishCard();
    const waiting = storedRows().find((row) => row.id === published.id)?.metadata?.envAssist;
    expect(waiting, 'the card waits for the user before the grant').toMatchObject({ phase: 'needs_user' });
    if (!waiting) return;
    vi.setSystemTime(RECEIPT_AT - 1_000);
    const resolved = await resolveEnvAssistNotice(waiting);
    expect(resolved).toMatchObject({ phase: 'resolved', updatedAt: RECEIPT_AT - 1_000 });

    const rows = storedRows();
    expect(ids(rows)).toEqual([SOURCE, 'a1', published.id, 't1']);
    expect(rows[2]?.metadata?.envAssist).toMatchObject({ phase: 'resolved' });
    expect(ids(projectResumeHistory(rows, SOURCE, RUN).inferenceMessages)).toEqual([SOURCE, 'a1', 't1']);
    expect(ids(projectInferenceHistory(rows))).toEqual([SOURCE, 'a1', 't1']);
  });

  it('normal control: the next turn sees the reply and its own request, row for row, without the cards', async () => {
    const { id: cardId } = await publishCard();
    const history: Message[] = [
      ...storedRows(),
      { id: 'a2', role: 'assistant', content: '「Neo E2E 专属提醒列表」里目前有 1 条提醒。', timestamp: RECEIPT_AT + 1_000 },
      { id: 'u2', role: 'user', content: '把这条提醒标记为已完成', timestamp: RECEIPT_AT + 2_000 },
      {
        id: 'goal-start:u2', role: 'assistant', content: '', timestamp: RECEIPT_AT + 3_000,
        metadata: { goalNotice: { kind: 'start', goal: '把项目周报整理成三条要点' } },
      },
    ];
    const storedIds = ids(history);

    const kept = projectInferenceHistory(history);

    expect(storedIds).toEqual([SOURCE, 'a1', cardId, 't1', 'a2', 'u2', 'goal-start:u2']);
    expect(ids(kept)).toEqual([SOURCE, 'a1', 't1', 'a2', 'u2']);
    // The projection only chooses rows: it does not rewrite the ones it keeps or the list it was given.
    expect(kept[1]).toBe(history[1]);
    expect(kept.at(-1)).toBe(history[5]);
    expect(history).toHaveLength(7);
  });

  it('normal control: a history without a card is returned row for row', () => {
    const rows: Message[] = [
      { id: SOURCE, role: 'user', content: '看下最近三封邮件', timestamp: ASKED },
      { id: 'a1', role: 'assistant', content: '最近三封邮件：…', timestamp: ASKED + 1_000 },
      { id: 'u2', role: 'user', content: '谢谢', timestamp: ASKED + 2_000 },
    ];

    const kept = projectInferenceHistory(rows);

    expect(kept).toEqual(rows);
    expect(kept[1]).toBe(rows[1]);
  });
});
