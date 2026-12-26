#!/usr/bin/env node
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';

const HOST = '127.0.0.1';
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const spec = JSON.parse(fs.readFileSync(path.join(moduleDir, 'scenario-spec.json'), 'utf8'));

function collectDefaultTaskPrompts() {
  const prompts = [];
  const taskSpec = spec.controlledTask ?? {};
  for (const group of [taskSpec.baselinePrompts, taskSpec.attachPrompts]) {
    if (group && typeof group === 'object') {
      for (const val of Object.values(group)) {
        if (typeof val === 'string' && val.trim()) prompts.push(val.trim());
      }
    }
  }
  return prompts;
}

const DEFAULT_CONTROLLED_PROMPTS = collectDefaultTaskPrompts();
const DEFAULT_COMPLETION_MARKER = spec.controlledTask?.completionMarker ?? 'MNOTE-SUMMARY-DONE';

function requireArgValue(flag, value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) {
    throw new Error(`${flag} requires a non-empty value`);
  }
  return value;
}

function parseCliArgs(argv) {
  const opts = {
    port: 0,
    dataDir: '',
    outDir: '',
    completionMarker: DEFAULT_COMPLETION_MARKER,
    initialMode: 'hold',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--stop-resume':
        opts.stopResume = true;
        break;
      case '--port': {
        const raw = requireArgValue(arg, next);
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
          throw new Error(`Invalid --port "${raw}"`);
        }
        opts.port = parsed;
        i += 1;
        break;
      }
      case '--data-dir':
        opts.dataDir = path.resolve(requireArgValue(arg, next));
        i += 1;
        break;
      case '--out-dir':
        opts.outDir = path.resolve(requireArgValue(arg, next));
        i += 1;
        break;
      case '--completion-marker':
        opts.completionMarker = requireArgValue(arg, next);
        i += 1;
        break;
      case '--mode': {
        const mode = requireArgValue(arg, next);
        if (mode !== 'hold' && mode !== 'immediate') {
          throw new Error(`--mode must be "hold" or "immediate" (got "${mode}")`);
        }
        opts.initialMode = mode;
        i += 1;
        break;
      }
      default:
        throw new Error(`Unknown option for loopback-model-stub: ${arg}`);
    }
  }
  return opts;
}

async function readJsonBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += String(chunk);
  }
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(`${JSON.stringify(payload)}\n`);
}

function extractMessagesText(messages) {
  if (!Array.isArray(messages)) return '';
  return messages
    .map((msg) => {
      if (!msg || typeof msg !== 'object') return '';
      if (typeof msg.content === 'string') return msg.content;
      if (Array.isArray(msg.content)) {
        return msg.content
          .map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .join(' ');
      }
      return '';
    })
    .join('\n');
}

function sendImmediateCompletion(res, requestId, stream, contentText, toolCall) {
  const message = toolCall
    ? { role: 'assistant', tool_calls: [toolCall] }
    : { role: 'assistant', content: contentText };
  const finish = toolCall ? 'tool_calls' : 'stop';
  if (!stream) {
    writeJson(res, 200, {
      id: `chatcmpl-${requestId}`,
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message,
          finish_reason: finish,
        },
      ],
      usage: { prompt_tokens: 32, completion_tokens: 24, total_tokens: 56 },
    });
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'close',
  });
  res.write(
    `data: ${JSON.stringify({
      id: `chatcmpl-${requestId}`,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: toolCall ? { role: 'assistant', tool_calls: [{ index: 0, ...toolCall }] } : message }],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({
      id: `chatcmpl-${requestId}`,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: { prompt_tokens: 32, completion_tokens: 24, total_tokens: 56 },
    })}\n\n`,
  );
  res.end('data: [DONE]\n\n');
}

function readDbSnapshot(dataDir, sessionIdFilter, stopResume) {
  if (!dataDir) {
    return { exists: false, dbPath: null, runs: [], sessions: [], messages: [] };
  }
  const dbPath = path.join(dataDir, 'code-agent.db');
  if (!fs.existsSync(dbPath)) {
    return { exists: false, dbPath, runs: [], sessions: [], messages: [] };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    );
    const runs = tables.has('durable_runs')
      ? db
          .prepare(
            sessionIdFilter
              ? 'SELECT run_id AS runId, session_id AS sessionId, status, attempt, created_at AS createdAt, updated_at AS updatedAt, terminal_at AS terminalAt FROM durable_runs WHERE session_id = ? ORDER BY created_at ASC'
              : 'SELECT run_id AS runId, session_id AS sessionId, status, attempt, created_at AS createdAt, updated_at AS updatedAt, terminal_at AS terminalAt FROM durable_runs ORDER BY created_at ASC',
          )
          .all(...(sessionIdFilter ? [sessionIdFilter] : []))
      : [];
    if (stopResume && runs.length) {
      const cause = db.prepare("SELECT json_extract(envelope_json, '$.interruptCause') AS cause FROM durable_runs WHERE run_id = ?");
      for (const run of runs) run.interruptCause = cause.get(run.runId).cause;
    }
    const sessions = tables.has('sessions')
      ? db
          .prepare(
            sessionIdFilter
              ? 'SELECT id, title, status, updated_at AS updatedAt FROM sessions WHERE id = ? ORDER BY updated_at DESC'
              : 'SELECT id, title, status, updated_at AS updatedAt FROM sessions ORDER BY updated_at DESC',
          )
          .all(...(sessionIdFilter ? [sessionIdFilter] : []))
      : [];
    const messages = tables.has('messages')
      ? db
          .prepare(
            sessionIdFilter
              ? 'SELECT id, session_id AS sessionId, role, content, timestamp FROM messages WHERE session_id = ? ORDER BY timestamp ASC'
              : 'SELECT id, session_id AS sessionId, role, content, timestamp FROM messages ORDER BY timestamp ASC',
          )
          .all(...(sessionIdFilter ? [sessionIdFilter] : []))
      : [];
    return { exists: true, dbPath, runs, sessions, messages };
  } finally {
    db.close();
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let holdMode = opts.initialMode;
  let holdSubstring = '';
  let nextSeq = 0;
  let totalChatRequests = 0;
  const activeRequests = new Map();
  const completedRequests = [];
  const checklist = opts.stopResume && spec.scenarios['stop-and-quit-resume'];
  let skillRequestId;
  let writerCall;

  function matchesControlledPrompt(messagesText) {
    if (holdSubstring) {
      return messagesText.includes(holdSubstring);
    }
    if (DEFAULT_CONTROLLED_PROMPTS.some((prompt) => messagesText.includes(prompt))) {
      return true;
    }
    return messagesText.includes('TASK-BASELINE-') || messagesText.includes('TASK-ATTACH-');
  }

  function buildStatusSnapshot() {
    return {
      ok: true,
      holdMode,
      holdSubstring: holdSubstring || null,
      completionMarker: opts.completionMarker,
      totalChatRequests,
      skillRequestId, writerCall,
      activeCount: activeRequests.size,
      activeRequests: Array.from(activeRequests.values()).map((entry) => ({
        requestId: entry.requestId,
        startedAt: entry.startedAt,
        stream: entry.stream,
        matchedControlledPrompt: entry.matchedControlledPrompt,
        promptPreview: entry.promptPreview,
      })),
      completedRequests: [...completedRequests],
    };
  }

  function persistSummaryIfRequested() {
    if (!opts.outDir) return;
    try {
      const diagDir = path.join(opts.outDir, 'diagnostics');
      fs.mkdirSync(diagDir, { recursive: true });
      fs.writeFileSync(
        path.join(diagDir, 'loopback-model-stub.json'),
        `${JSON.stringify(buildStatusSnapshot(), null, 2)}\n`,
        'utf8',
      );
    } catch {
      // Diagnostic write is best-effort during shutdown.
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      const parsedUrl = new URL(req.url ?? '/', `http://${HOST}`);
      const pathname = parsedUrl.pathname;

      if (req.method === 'GET' && pathname === '/__stub/status') {
        writeJson(res, 200, buildStatusSnapshot());
        return;
      }

      if (req.method === 'GET' && pathname === '/__stub/db-snapshot') {
        const sessionId = parsedUrl.searchParams.get('sessionId') || '';
        try {
          // End the observer process before measuring Windows WAL/SHM cleanup.
          // A long-lived test server must not own any SQLite handles at quit.
          const snapshot = opts.stopResume
            ? JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read-stop-run', opts.dataDir, sessionId],
                { encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 8 * 1024 * 1024 }))
            : readDbSnapshot(opts.dataDir, sessionId, false);
          writeJson(res, 200, { ok: true, ...snapshot });
        } catch (err) {
          writeJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/__stub/control') {
        const body = await readJsonBody(req);
        const action = body.action;
        if (action === 'hold') {
          holdMode = 'hold';
          holdSubstring = typeof body.promptSubstring === 'string' ? body.promptSubstring : '';
          writeJson(res, 200, buildStatusSnapshot());
          return;
        }
        if (action === 'immediate') {
          holdMode = 'immediate';
          holdSubstring = '';
          writeJson(res, 200, buildStatusSnapshot());
          return;
        }
        if (action === 'release-all' || action === 'release-next') {
          const suffixText = typeof body.summaryText === 'string' && body.summaryText.trim()
            ? body.summaryText.trim()
            : `2. 周五中午前完成全部待办核对（${opts.completionMarker}）。`;
          const entries = Array.from(activeRequests.values());
          const targets = action === 'release-next' ? entries.slice(0, 1) : entries;
          const releasedIds = [];
          for (const entry of targets) {
            entry.release(suffixText);
            releasedIds.push(entry.requestId);
          }
          persistSummaryIfRequested();
          writeJson(res, 200, { ...buildStatusSnapshot(), releasedIds });
          return;
        }
        writeJson(res, 400, { ok: false, error: `Unknown control action "${String(action)}"` });
        return;
      }

      if (req.method === 'POST' && pathname === '/__stub/shutdown') {
        persistSummaryIfRequested();
        for (const entry of Array.from(activeRequests.values())) {
          entry.abortForShutdown();
        }
        writeJson(res, 200, { ok: true, shuttingDown: true });
        setImmediate(() => {
          server.close();
          server.closeAllConnections();
        });
        return;
      }

      if (req.method === 'POST' && pathname.endsWith('/chat/completions')) {
        const payload = await readJsonBody(req);
        nextSeq += 1;
        totalChatRequests += 1;
        const requestId = `req-${nextSeq}`;
        const stream = payload.stream !== false;
        const messagesText = extractMessagesText(payload.messages);
        const bash = checklist && payload.tools?.find(t => t.function?.name === 'Bash');
        const skill = bash && messagesText.includes(checklist.prompt.slice(6)) &&
          messagesText.includes('<required-skill-invocation name="test"');
        // Follow-up suggestions quote the previous turn, including its task marker.
        // They must finish immediately, even between release-all and the next hold.
        const matchedControlledPrompt = checklist
          ? Boolean(skill && !writerCall)
          : payload.stream === true && matchesControlledPrompt(messagesText);
        const promptPreview = messagesText.slice(-160);
        const startedAt = new Date().toISOString();

        if (skill && !skillRequestId && !messagesText.includes(checklist.steer)) skillRequestId = requestId;
        if (bash && skillRequestId && !writerCall && messagesText.includes(checklist.steer)) {
          const call = {
            id: 'call_checklist_4821', type: 'function',
            function: { name: 'Bash', arguments: JSON.stringify({ command: checklist.command, run_in_background: false }) },
          };
          writerCall = { requestId, startedAt, steer: checklist.steer, call };
          sendImmediateCompletion(res, requestId, stream, '', call);
          persistSummaryIfRequested();
          return;
        }

        if (holdMode !== 'hold' || !matchedControlledPrompt) {
          const immediateText = checklist ? 'Continuing the keyboard shortcut review for MNOTE-4821.' : matchedControlledPrompt
            ? `周会纪要汇总：1. 核对版本发布项；2. 周五中午前完成回归确认（${opts.completionMarker}）。`
            : '周会纪要待办汇总';
          sendImmediateCompletion(res, requestId, stream, immediateText);
          completedRequests.push({
            requestId,
            startedAt,
            endedAt: new Date().toISOString(),
            stream,
            matchedControlledPrompt,
            outcome: 'completed-immediate',
            promptPreview,
          });
          persistSummaryIfRequested();
          return;
        }

        let settled = false;
        const prefixText = checklist ? 'Reviewing the release checklist.' : '正在汇总本周周会纪要待办事项：1. 核对版本发布清单；';
        if (stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(
            `data: ${JSON.stringify({
              id: `chatcmpl-${requestId}`,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { role: 'assistant', content: prefixText } }],
            })}\n\n`,
          );
        }

        const settle = (outcome) => {
          if (settled) return;
          settled = true;
          activeRequests.delete(requestId);
          completedRequests.push({
            requestId,
            startedAt,
            endedAt: new Date().toISOString(),
            stream,
            matchedControlledPrompt,
            outcome,
            promptPreview,
          });
          persistSummaryIfRequested();
        };

        const onDisconnect = () => {
          settle('client-aborted');
        };
        req.on('aborted', onDisconnect);
        res.on('close', () => {
          if (!settled) settle('client-aborted');
        });

        activeRequests.set(requestId, {
          requestId,
          startedAt,
          stream,
          matchedControlledPrompt,
          promptPreview,
          release(suffixText) {
            if (settled) return;
            settle('completed');
            if (!stream) {
              writeJson(res, 200, {
                id: `chatcmpl-${requestId}`,
                object: 'chat.completion',
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: `${prefixText}${suffixText}` },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 40, completion_tokens: 36, total_tokens: 76 },
              });
              return;
            }
            res.write(
              `data: ${JSON.stringify({
                id: `chatcmpl-${requestId}`,
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta: { content: suffixText } }],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                id: `chatcmpl-${requestId}`,
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 40, completion_tokens: 36, total_tokens: 76 },
              })}\n\n`,
            );
            res.end('data: [DONE]\n\n');
          },
          abortForShutdown() {
            if (settled) return;
            settle('stub-shutdown');
            try {
              res.destroy();
            } catch {
              // Socket already closed.
            }
          },
        });
        persistSummaryIfRequested();
        return;
      }

      writeJson(res, 404, { error: 'not-found', path: pathname });
    })().catch((err) => {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        res.destroy();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, HOST, () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP loopback address for loopback-model-stub');
  }
  const baseUrl = `http://${HOST}:${addr.port}`;
  process.stdout.write(`${JSON.stringify({ ok: true, host: HOST, port: addr.port, baseUrl })}\n`);

  const shutdownSignal = () => {
    persistSummaryIfRequested();
    server.close();
    server.closeAllConnections();
  };
  process.on('SIGINT', shutdownSignal);
  process.on('SIGTERM', shutdownSignal);
}

if (process.argv[2] === '--read-stop-run') {
  process.stdout.write(JSON.stringify(readDbSnapshot(requireArgValue('--data-dir', process.argv[3]), process.argv[4], true)));
} else {
  await main();
}
