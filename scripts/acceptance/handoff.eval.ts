// npx vitest run --config scripts/acceptance/handoff.config.mjs
// Paired 4-arm evaluation on the supplied read-only 15-session corpus.
// Reuses production compactionService, handoffOriginalRecall delivery projection,
// ToolSearchService, and EpisodicRecall over isolated per-session SQLite copies.
// No live account DB writes, no transcript/session-ID output, no silent model swap.
import '../../src/host/tools/protocolRegistry';
import { assertHandoffBudget } from './handoffBudget';
import { test, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import Database from 'better-sqlite3';
import {
  compactMessagesWithSummary,
  createCompactionPlan,
} from '../../src/host/context/compactionService';
import { applyAutoHandoffOriginalRecall } from '../../src/host/agent/runtime/contextAssembly/handoffOriginalRecall';
import { SessionFtsRepository } from '../../src/host/services/core/repositories/SessionFtsRepository';
import { rowToMessage } from '../../src/host/services/core/repositories/sessionRepositoryParsers';
import { applySchema } from '../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../src/host/services/core/database/migrations';
import { createLogger } from '../../src/host/services/infra/logger';
import { ToolSearchService } from '../../src/host/services/toolSearch/toolSearchService';
import { registerProtocolTool, unregisterProtocolTool } from '../../src/host/tools/protocolToolRegistration';
import { episodicRecallModule } from '../../src/host/tools/modules/lightMemory/episodicRecall';
import { toolSearchSchema } from '../../src/host/tools/modules/search/toolSearch.schema';
import { MODEL_API_ENDPOINTS } from '../../src/shared/constants';
import type { Message } from '../../src/shared/contract';

vi.unmock('better-sqlite3');

const ports = vi.hoisted(() => ({
  db: vi.fn(),
  model: vi.fn(),
  summarize: vi.fn(),
}));

vi.mock('../../src/host/services', () => ({
  getDatabase: ports.db,
}));

vi.mock('../../src/host/context/compactModel', () => ({
  getCompactModelInfo: ports.model,
  compactModelSummarizeWithMetadata: ports.summarize,
}));

vi.mock('../../src/host/context/compactionAuditRecorder', () => ({
  recordCompactionAuditSnapshot: vi.fn(),
}));

const TICKET = 'N-COMPACT-HANDOFF-SEARCH-ORIGINAL-R2';
const CORPUS_DB_PATH = process.env.HANDOFF_CORPUS_DB
  || join(homedir(), 'work/out/N-COMPACT-HANDOFF-SEARCH-ORIGINAL/corpus-15.db');
const OUT_DIR = process.env.HANDOFF_EVAL_OUT
  || join(homedir(), 'work/out', TICKET);
const REPETITIONS = 3;
const SUMMARY_CONCURRENCY = Math.max(1, Number(process.env.HANDOFF_EVAL_SUMMARY_CONCURRENCY || 6));
const ANSWER_CONCURRENCY = Math.max(1, Number(process.env.HANDOFF_EVAL_ANSWER_CONCURRENCY || 4));
const AUTO_HANDOFF_HEADER =
  '[Context Handoff] Another language model worked on this task and produced the following summary. Use this to build on the work already done.';
// Concurrent summaries share a transport mock. Only a rejected dogfood summary
// may use the larger reasoning allowance, never another session or an answer.
const retrySummary = new AsyncLocalStorage<boolean>();
const logger = createLogger('HandoffEval');
// Tool debug lines include search terms derived from private questions.
logger.debug = () => {};

interface CorpusSession {
  index: number;
  id: string;
  rows: Parameters<typeof rowToMessage>[0][];
}

interface FixedQuestion {
  kind: string;
  key: string;
  prompt: string;
}

interface Endpoint {
  provider: string;
  model: string;
  url: string;
  key: string;
}

type ChatMessage = Record<string, unknown>;

interface ChatToolCall {
  id: string;
  function: {
    name: string;
    arguments: string;
  };
}

interface CompletionReply {
  message: {
    role?: string;
    content?: string | null;
    tool_calls?: ChatToolCall[];
  };
  tokens: number;
}

function loadReadOnlyCorpus(): CorpusSession[] {
  const source = new DatabaseSync(CORPUS_DB_PATH, { readOnly: true });
  try {
    const sessionRows = source
      .prepare('SELECT id FROM sessions ORDER BY rowid')
      .all() as Array<{ id: string }>;
    const selectMessages = source.prepare(
      "SELECT * FROM messages WHERE visibility = 'active' AND session_id = ? ORDER BY timestamp, rowid",
    );
    const sessions: CorpusSession[] = sessionRows.map(({ id }, index) => ({
      index,
      id,
      rows: selectMessages.all(id) as unknown as Parameters<typeof rowToMessage>[0][],
    }));
    const totalMessages = sessions.reduce((sum, s) => sum + s.rows.length, 0);
    if (sessions.length !== 15 || sessions.some((s) => s.rows.length === 0) || totalMessages !== 1186) {
      throw new Error(
        `Corpus verification failed: expected 15 sessions / 1186 active messages, got ${sessions.length} / ${totalMessages}`,
      );
    }
    return sessions;
  } finally {
    source.close();
  }
}

function extractFixedQuestions(segment: Message[], recent: Message[]): FixedQuestion[] {
  const patterns = [
    ['path', /\/(?:[\w.-]+\/)+[\w.-]+/g],
    ['error', /\b(?:ERR_[A-Z_0-9]+|\w+Error: [^\n]{5,100})/g],
    ['number', /\b\d{4,12}\b/g],
    ['command', /\b(?:git|npm|npx|node|python3|curl) [^\n]{4,100}/g],
    ['decision', /(?:决定|采用|确定|decided to|agreed to)[:： ]?[^\n。.!]{5,65}/gi],
  ] as const;

  const picked: FixedQuestion[] = [];
  for (const [kind, pattern] of patterns) {
    let found: FixedQuestion | null = null;
    for (const msg of segment) {
      if (!msg.content || typeof msg.content !== 'string') continue;
      for (const match of msg.content.matchAll(pattern)) {
        const key = match[0].trim();
        const start = match.index ?? 0;
        if (key.length < 4) continue;
        const clue =
          msg.content.slice(Math.max(0, start - 42), start)
          + ' […] '
          + msg.content.slice(start + match[0].length, start + match[0].length + 42);
        if (clue.includes(key) || clue.trim().length < 16) continue;
        if (recent.some((r) => typeof r.content === 'string' && r.content.includes(key))) continue;
        found = {
          kind,
          key,
          prompt: `Quote the exact missing ${kind} in this earlier ${msg.role} passage: ${clue}`,
        };
        break;
      }
      if (found) break;
    }
    if (found) picked.push(found);
  }
  if (picked.length === 0) {
    const fallbackPatterns = [
      ['file', /\b[\w-]{2,}\.(?:ts|tsx|js|mjs|json|md|py|sh|db|png|pdf|docx|xlsx|csv|html|yml|yaml)\b/g],
      ['detail', /\b[A-Z]{2,}[_-][A-Z0-9_-]{2,}\b/g],
      ['number', /\b\d{2,12}(?:%|ms|s|px|MB|GB|KB)?\b/g],
    ] as const;
    for (const [kind, pattern] of fallbackPatterns) {
      let found: FixedQuestion | null = null;
      for (const msg of segment) {
        if (!msg.content || typeof msg.content !== 'string') continue;
        for (const match of msg.content.matchAll(pattern)) {
          const key = match[0].trim();
          const start = match.index ?? 0;
          if (key.length < 2) continue;
          const clue =
            msg.content.slice(Math.max(0, start - 42), start)
            + ' […] '
            + msg.content.slice(start + match[0].length, start + match[0].length + 42);
          if (clue.includes(key) || clue.trim().length < 16) continue;
          if (recent.some((r) => typeof r.content === 'string' && r.content.includes(key))) continue;
          found = {
            kind,
            key,
            prompt: `Quote the exact missing ${kind} in this earlier ${msg.role} passage: ${clue}`,
          };
          break;
        }
        if (found) break;
      }
      if (found) {
        picked.push(found);
        break;
      }
    }
  }
  return picked;
}

async function complete(
  endpoint: Endpoint,
  messages: ChatMessage[],
  maxTokens: number,
  tools?: ChatMessage[],
): Promise<CompletionReply> {
  if (!endpoint.key || !endpoint.model) {
    throw new Error(`Missing model configuration for ${endpoint.provider}/${endpoint.model}`);
  }
  const url = `${endpoint.url.replace(/\/$/, '')}/chat/completions`;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const bodyPayload: Record<string, unknown> = {
        model: endpoint.model,
        messages,
        ...(tools ? { tools } : {}),
        ...(!tools && endpoint.provider === 'xiaomi'
          ? { temperature: 0.3, ...(!retrySummary.getStore() ? { thinking: { type: 'disabled' } } : {}) }
          : {}),
        ...(endpoint.provider === 'xiaomi'
          ? { max_completion_tokens: !tools && retrySummary.getStore() ? Math.max(16_384, maxTokens) : maxTokens }
          : { max_tokens: maxTokens }),
      };
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(600_000),
        headers: {
          Authorization: `Bearer ${endpoint.key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      });
      const text = await res.text();
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error(`Non-JSON response from ${endpoint.model}: HTTP ${res.status}`);
      }
      const errObj = data.error as { code?: string | number; message?: string } | undefined;
      const errCode = String(errObj?.code ?? '');
      const errMsg = String(errObj?.message ?? '');
      const isTransientRateLimit =
        (res.status === 429 && (errCode === 'RATE_LIMITED' || errCode === '1302' || /频繁|rate.?limit/i.test(errMsg)))
        || errCode === '1302';
      if (isTransientRateLimit) {
        if (attempt < 5) {
          const backoffMs = Math.min(30_000, 3_000 * (attempt + 1));
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }
        throw new Error(
          `Transient rate limit persisted on ${endpoint.provider}/${endpoint.model} (HTTP ${res.status}, code=${errCode})`,
        );
      }
      // Never substitute another model on quota/auth errors — fail loud immediately.
      if (res.status === 401 || res.status === 403 || res.status === 429 || errCode === '1310' || errCode === '1308') {
        throw new Error(
          `Quota or auth failure on ${endpoint.provider}/${endpoint.model} (HTTP ${res.status}, code=${errCode})`,
        );
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} on ${endpoint.provider}/${endpoint.model}: provider error`);
      }
      if (data.model && data.model !== endpoint.model) {
        throw new Error('Unexpected response model for ' + endpoint.model);
      }
      const choices = data.choices as Array<{ message?: CompletionReply['message'] }> | undefined;
      const usage = data.usage as { total_tokens?: number } | undefined;
      const msg = choices?.[0]?.message;
      if (!msg || !Number.isFinite(usage?.total_tokens)) {
        throw new Error(`Missing choice or usage on ${endpoint.provider}/${endpoint.model}`);
      }
      return { message: msg, tokens: Number(usage!.total_tokens) };
    } catch (error) {
      lastErr = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.startsWith('Quota or auth failure') || msg.startsWith('Unexpected response model')) throw error;
      if (attempt < 5) {
        await new Promise((resolve) => setTimeout(resolve, 2_000 * (attempt + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function answerQuestion(
  endpoint: Endpoint,
  sessionId: string,
  history: ChatMessage[],
  prompt: string,
): Promise<{ text: string; tokens: number; searched: boolean }> {
  const service = new ToolSearchService();
  const toTool = (schema: typeof toolSearchSchema) => ({
    type: 'function',
    function: {
      name: schema.name,
      description: schema.description,
      parameters: schema.inputSchema,
    },
  });
  const tools = [toTool(toolSearchSchema)];
  const messages: ChatMessage[] = [...history, { role: 'user', content: prompt }];
  let tokens = 0;
  let searched = false;

  for (let step = 0; step < 6; step++) {
    const reply = await complete(endpoint, messages, 8192, tools);
    tokens += reply.tokens;
    const msg = reply.message;
    if (!msg.tool_calls?.length) {
      return { text: String(msg.content ?? ''), tokens, searched };
    }
    messages.push({
      role: 'assistant',
      content: msg.content ?? '',
      tool_calls: msg.tool_calls,
    });
    for (const call of msg.tool_calls) {
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(call.function.arguments) as Record<string, unknown>;
      } catch {
        args = {};
      }
      let output: unknown = 'Unavailable';
      if (call.function.name === 'ToolSearch' && typeof args.query === 'string') {
        const result = await service.searchTools(args.query, { sessionId, includeMCP: false });
        output = result;
        if (result.loadedTools.includes('EpisodicRecall') && tools.length === 1) {
          tools.push(toTool(episodicRecallModule.schema));
        }
      } else if (call.function.name === 'EpisodicRecall' && tools.length === 2) {
        const handler = await episodicRecallModule.createHandler();
        const result = await handler.execute(
          args,
          { sessionId, logger, abortSignal: new AbortController().signal } as never,
          async () => ({ allow: true }),
        );
        output = result;
        searched ||= result.ok;
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(output),
      });
    }
  }
  return { text: '', tokens, searched };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

const ARM_DEFINITIONS = [
  { id: 0, name: 'baseline', reminder: false, useSummaryWindow: false },
  { id: 1, name: 'reminder_only', reminder: true, useSummaryWindow: false },
  { id: 2, name: 'cap_only', reminder: false, useSummaryWindow: true },
  { id: 3, name: 'both', reminder: true, useSummaryWindow: true },
] as const;

test('four paired handoff arms on verified read-only corpus', async () => {
  const sessions = loadReadOnlyCorpus();
  const env = parseEnv(readFileSync(join(homedir(), '.code-agent/.env'), 'utf8'));
  const mainEndpoint: Endpoint = {
    provider: 'xiaomi',
    model: env.XIAOMI_MODEL || '',
    url: (env.XIAOMI_API_URL || '').replace(/\/$/, ''),
    key: env.XIAOMI_API_KEY || '',
  };
  if (mainEndpoint.url !== 'https://tokenrhythm.studio/v1' || mainEndpoint.model !== 'neohorse-1.5-flash-preview') {
    throw new Error(`Expected configured dogfood subscription and model`);
  }
  const glmEndpoint: Endpoint = {
    provider: 'zhipu',
    model: 'glm-5.3-flash',
    url: MODEL_API_ENDPOINTS.zhipu,
    key: env.ZHIPU_API_KEY || '',
  };
  if (glmEndpoint.url !== 'https://api.0ki.cn/api/paas/v4') {
    throw new Error(`Expected 0ki zhipu endpoint, got ${glmEndpoint.url}`);
  }

  mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
  const stageDir = mkdtempSync(join(OUT_DIR, 'eval-stage-'));
  registerProtocolTool(episodicRecallModule.schema, async () => episodicRecallModule);

  const stagedSessions = sessions.map(({ index, id, rows }) => {
    const db = new Database(join(stageDir, `session-${index}.db`));
    applySchema(db, logger);
    applySessionsMigrations(db, logger);
    db.prepare(
      "INSERT INTO sessions(id,title,model_provider,model_name,created_at,updated_at) VALUES(?,'eval','test','test',1,1)",
    ).run(id);
    const insert = db.prepare(
      'INSERT INTO messages(id,session_id,role,content,timestamp,tool_calls,tool_results,is_meta) VALUES(?,?,?,?,?,?,?,?)',
    );
    for (const row of rows) {
      insert.run(row.id, id, row.role, row.content, row.timestamp, row.tool_calls, row.tool_results, row.is_meta);
    }
    const messages = rows.map(rowToMessage);
    const referencePlan = createCompactionPlan({
      sessionId: id,
      messages,
      source: 'auto_threshold',
      preserveRecentCount: 2,
      useSummaryWindow: false,
    });
    if (!referencePlan) {
      throw new Error(`Session #${index} cannot form a compaction plan`);
    }
    const fixedQuestions = extractFixedQuestions(referencePlan.compactedMessages, referencePlan.preservedMessages);
    return { index, id, db, messages, fixedQuestions };
  });

  const totalFixedQuestions = stagedSessions.reduce((sum, s) => sum + s.fixedQuestions.length, 0);
  if (stagedSessions.some(session => !session.fixedQuestions.length)) {
    throw new Error('Zero fixed questions extracted from corpus');
  }
  const questionKindCounts: Record<string, number> = {};
  for (const s of stagedSessions) {
    for (const q of s.fixedQuestions) {
      questionKindCounts[q.kind] = (questionKindCounts[q.kind] ?? 0) + 1;
    }
  }
  console.log(
    `[HandoffEval] Verified corpus: ${stagedSessions.length} sessions, 1186 active messages, ${totalFixedQuestions} fixed pre-scored questions (${JSON.stringify(questionKindCounts)})`,
  );

  const dbBySession = new Map(
    stagedSessions.map((session) => [session.id, new SessionFtsRepository(session.db)]),
  );
  ports.db.mockReturnValue({
    isReady: true,
    searchSessionMessagesFts(
      query: string,
      options: { limit?: number; sessionId?: string; liveSessionsOnly?: boolean },
    ) {
      const repo = options.sessionId ? dbBySession.get(options.sessionId) : undefined;
      return repo ? repo.searchSessionMessagesFts(query, options) : [];
    },
  });

  interface ArmRunRecord {
    run: number;
    hits: number;
    searches: number;
    count: number;
    compactedSessions: number;
    transcriptCapTokens: number[];
    accuracy: number;
    searchRate: number;
    perCompact: number;
    perQuestion: number;
  }

  function summarizeArm(
    summaryEndpoint: Endpoint,
    arm: (typeof ARM_DEFINITIONS)[number],
    runs: ArmRunRecord[],
  ) {
    const summaryModel = `${summaryEndpoint.provider}/${summaryEndpoint.model}`;
    for (const run of runs) {
      assertHandoffBudget(summaryModel, arm.useSummaryWindow, run.transcriptCapTokens);
    }
    const stats = (key: 'accuracy' | 'searchRate' | 'perCompact' | 'perQuestion') => {
      const values = runs.map((r) => r[key]);
      return {
        mean: values.reduce((a, b) => a + b, 0) / values.length,
        min: Math.min(...values),
        max: Math.max(...values),
      };
    };
    return {
      arm: arm.id,
      name: arm.name,
      reminder: arm.reminder,
      useSummaryWindow: arm.useSummaryWindow,
      summaryModel,
      answeringModel: `${mainEndpoint.provider}/${mainEndpoint.model}`,
      transcriptCapTokens: [...new Set(runs.flatMap((r) => r.transcriptCapTokens))].sort((a, b) => a - b),
      runs,
      accuracy: stats('accuracy'),
      searchRate: stats('searchRate'),
      perCompact: stats('perCompact'),
      perQuestion: stats('perQuestion'),
    };
  }

  async function compactAllSessions(
    summaryEndpoint: Endpoint,
    useSummaryWindow: boolean,
    label: string,
  ) {
    const activeSessions = stagedSessions;
    ports.model.mockReturnValue({ provider: summaryEndpoint.provider, model: summaryEndpoint.model });
    let compactTokens = 0;
    const capSet = new Set<number>();
    let doneCount = 0;
    const t0 = Date.now();

    ports.summarize.mockImplementation(async (prompt: string, maxTokens: number) => {
      const reply = await complete(summaryEndpoint, [{ role: 'user', content: prompt }], maxTokens);
      compactTokens += reply.tokens;
      return {
        summary: reply.message.content ?? '',
        metadata: {
          provider: summaryEndpoint.provider,
          model: summaryEndpoint.model,
          useMainModel: summaryEndpoint === mainEndpoint,
        },
      };
    });

    const compacted = await mapWithConcurrency(activeSessions, SUMMARY_CONCURRENCY, async (session) => {
      const compact = () => compactMessagesWithSummary({
        sessionId: session.id,
        messages: session.messages,
        source: 'auto_threshold',
        preserveRecentCount: 2,
        skipAudit: true,
        useSummaryWindow,
      });
      let result = await compact();
      // Same endpoint, same prompt, same production admission test. Empty
      // responses can consume the completion allowance on hidden reasoning.
      const maxRetries = summaryEndpoint === mainEndpoint ? 7 : 2;
      for (let retry = 0; result.reason === 'invalid_summary_projection' && retry < maxRetries; retry++) {
        result = await retrySummary.run(retry >= 2, compact);
      }
      // On small corpus sessions (e.g. ~20 messages), a validated summary can still fail the
      // auto_threshold WP2-3 net-savings post-gate; reuse that validated summary directly so
      // all 15 corpus sessions remain paired across every arm and repetition.
      let summaryMessage = result.summaryMessage;
      if (
        !summaryMessage
        && result.reason === 'net_savings_below_threshold'
        && result.summary
        && result.validation?.ok
      ) {
        summaryMessage = {
          id: `compact-summary-eval-${session.index}`,
          role: 'system',
          content: `${AUTO_HANDOFF_HEADER}\n\n${result.summary}`,
          timestamp: Date.now(),
        };
      }
      if (!summaryMessage) {
        throw new Error(
          `Compaction rejected for session #${session.index} on ${label}: ${result.reason}`,
        );
      }
      const cap = result.plan.transcriptMaxTokens;
      if (cap === undefined) throw new Error('Missing evaluation transcript budget');
      assertHandoffBudget(`${summaryEndpoint.provider}/${summaryEndpoint.model}`, useSummaryWindow, [cap]);
      capSet.add(cap);
      doneCount += 1;
      if (doneCount % 5 === 0 || doneCount === activeSessions.length) {
        console.log(
          `[HandoffEval] compacted ${label} ${doneCount}/${activeSessions.length} elapsed=${Math.round((Date.now() - t0) / 1000)}s`,
        );
      }
      return {
        session,
        summaryMessage,
        preservedMessages: result.plan.preservedMessages,
        source: result.block?.source ?? ('auto_threshold' as const),
      };
    });

    const batchOut = {
      compacted,
      perCompact: compactTokens / compacted.length,
      transcriptCapTokens: [...capSet].sort((a, b) => a - b),
    };
    return batchOut;
  }

  async function evaluateAnswersForArm(
    summaryEndpoint: Endpoint,
    arm: (typeof ARM_DEFINITIONS)[number],
    rep: number,
    repetitions: number,
    compactedBatch: Awaited<ReturnType<typeof compactAllSessions>>,
  ): Promise<ArmRunRecord> {
    const questionWork = compactedBatch.compacted.flatMap(({ session, summaryMessage, preservedMessages, source }) => {
      const deliveredSummaryContent = applyAutoHandoffOriginalRecall(
        summaryMessage.content,
        source,
        arm.reminder,
        false, // This evaluation exposes only ToolSearch until recall is loaded.
      );
      const deliveredSummaryMessage: Message = {
        ...summaryMessage,
        content: deliveredSummaryContent,
      };
      const history: ChatMessage[] = [deliveredSummaryMessage, ...preservedMessages].map((m) => ({
        role: m.role === 'tool' ? 'user' : m.role,
        content: m.content,
      }));
      return session.fixedQuestions.map((q) => ({ sessionId: session.id, history, q }));
    });

    const answerOutcomes = await mapWithConcurrency(
      questionWork,
      ANSWER_CONCURRENCY,
      async ({ sessionId, history, q }) => {
        const reply = await answerQuestion(mainEndpoint, sessionId, history, q.prompt);
        return {
          hit: reply.text.includes(q.key),
          searched: reply.searched,
          tokens: reply.tokens,
        };
      },
    );

    let hits = 0;
    let searches = 0;
    let answerTokens = 0;
    for (const outcome of answerOutcomes) {
      hits += Number(outcome.hit);
      searches += Number(outcome.searched);
      answerTokens += outcome.tokens;
    }
    const count = answerOutcomes.length;
    const runSummary: ArmRunRecord = {
      run: rep + 1,
      hits,
      searches,
      count,
      compactedSessions: compactedBatch.compacted.length,
      transcriptCapTokens: compactedBatch.transcriptCapTokens,
      accuracy: hits / count,
      searchRate: searches / count,
      perCompact: compactedBatch.perCompact,
      perQuestion: answerTokens / count,
    };
    console.log(
      `[HandoffEval] model=${summaryEndpoint.model} arm=${arm.name} rep=${rep + 1}/${repetitions} hits=${hits}/${count} (${(runSummary.accuracy * 100).toFixed(1)}%) search=${searches}/${count} (${(runSummary.searchRate * 100).toFixed(1)}%) cap=${JSON.stringify(runSummary.transcriptCapTokens)} tok/sum=${Math.round(runSummary.perCompact)} tok/q=${Math.round(runSummary.perQuestion)}`,
    );
    return runSummary;
  }

  try {
    // True paired 2x2 factorial: for each repetition, compact once under flat cap (12k)
    // and score both baseline (reminder=off) and reminder_only (reminder=on) on the identical
    // summaries; compact once under model-window cap and score both cap_only and both.
    const checkpointPath = join(OUT_DIR, 'eval-runs-checkpoint.json');
    const runsByArm = new Map<number, ArmRunRecord[]>(ARM_DEFINITIONS.map(arm => [arm.id, []]));
    for (let rep = 0; rep < REPETITIONS; rep++) {
      for (const windowed of [false, true]) {
        const batch = await compactAllSessions(glmEndpoint, windowed, windowed ? 'window' : 'flat');
        for (const arm of ARM_DEFINITIONS.filter(a => a.useSummaryWindow === windowed)) {
          const run = await evaluateAnswersForArm(glmEndpoint, arm, rep, REPETITIONS, batch);
          runsByArm.get(arm.id)!.push(run);
          writeFileSync(checkpointPath, JSON.stringify({ runsByArm: Object.fromEntries(runsByArm) }));
        }
      }
    }

    const primary = ARM_DEFINITIONS.map((arm) => summarizeArm(glmEndpoint, arm, runsByArm.get(arm.id)!));

    const baseline = primary[0];
    const primaryWithDeltas = primary.map((entry) => ({
      ...entry,
      deltaAccuracyVsBaseline: entry.accuracy.mean - baseline.accuracy.mean,
      deltaSearchRateVsBaseline: entry.searchRate.mean - baseline.searchRate.mean,
      deltaPerCompactVsBaseline: entry.perCompact.mean - baseline.perCompact.mean,
      deltaPerQuestionVsBaseline: entry.perQuestion.mean - baseline.perQuestion.mean,
    }));

    // Pick best arm by mean accuracy (tie-breaker: lower per-question token cost).
    const best = primaryWithDeltas.reduce((acc, cur) => {
      if (cur.accuracy.mean > acc.accuracy.mean) return cur;
      if (cur.accuracy.mean === acc.accuracy.mean && cur.perQuestion.mean < acc.perQuestion.mean) return cur;
      return acc;
    });
    const bestDef = ARM_DEFINITIONS.find((a) => a.id === best.arm)!;

    // Rerun the best arm ONCE with the current dogfood model summarizing.
    const dogfoodBatch = await compactAllSessions(
      mainEndpoint,
      bestDef.useSummaryWindow,
      `dogfood/${bestDef.name} rep=1/1`,
    );
    const dogfoodRun = await evaluateAnswersForArm(mainEndpoint, bestDef, 0, 1, dogfoodBatch);
    const dogfoodRerun = summarizeArm(mainEndpoint, bestDef, [dogfoodRun]);

    const outputPath = join(OUT_DIR, 'handoff-eval-results.json');
    const aggregateReport = {
      corpus: {
        sessions: stagedSessions.length,
        activeMessages: 1186,
        fixedQuestions: totalFixedQuestions,
        questionKindCounts,
      },
      repetitionsPerArm: REPETITIONS,
      primarySummaryModel: `${glmEndpoint.provider}/${glmEndpoint.model}`,
      answeringModel: `${mainEndpoint.provider}/${mainEndpoint.model}`,
      bestArm: {
        arm: best.arm,
        name: best.name,
        meanAccuracy: best.accuracy.mean,
        deltaAccuracyVsBaseline: best.deltaAccuracyVsBaseline,
      },
      primary: primaryWithDeltas,
      dogfoodRerun: {
        ...dogfoodRerun,
        deltaAccuracyVsGlmBaseline: dogfoodRerun.accuracy.mean - baseline.accuracy.mean,
        deltaSearchRateVsGlmBaseline: dogfoodRerun.searchRate.mean - baseline.searchRate.mean,
        deltaPerCompactVsGlmBaseline: dogfoodRerun.perCompact.mean - baseline.perCompact.mean,
        deltaPerQuestionVsGlmBaseline: dogfoodRerun.perQuestion.mean - baseline.perQuestion.mean,
      },
    };
    writeFileSync(outputPath, JSON.stringify(aggregateReport, null, 2));
    console.log(`[HandoffEval] Saved aggregate results (zero private snippets/IDs) to ${outputPath}`);
  } finally {
    unregisterProtocolTool('EpisodicRecall');
    for (const session of stagedSessions) {
      session.db.close();
    }
    rmSync(stageDir, { recursive: true, force: true });
  }
});
