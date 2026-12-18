import { createWorkspaceScope } from '../../../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../../../src/host/services/commandCenter/sessionCommandCenter';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../../src/host/task/backgroundTaskLedger';
import { resolveBackgroundRunTerminal } from '../../../../../src/host/task/backgroundRunOutcome';
import { TaskManager } from '../../../../../src/host/task/TaskManager';
import { TASK_OUTCOME_MARKER } from '../../../../../src/host/task/taskOutcomeMarkerStrip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CanUseToolFn,
  Logger,
  ToolContext,
} from '../../../../../src/host/protocol/tools';
import type { ToolContext as LegacyToolContext } from '../../../../../src/host/tools/types';

const { fetchDocumentMock } = vi.hoisted(() => ({
  fetchDocumentMock: vi.fn(),
}));

vi.mock('../../../../../src/host/tools/web/fetchDocument', () => ({
  fetchDocument: (...args: unknown[]) => fetchDocumentMock(...args),
}));

import { webFetchUnifiedModule } from '../../../../../src/host/tools/modules/network/webFetchUnified';
import { webFetchModule } from '../../../../../src/host/tools/modules/network/webFetch';
import { webFetchTool } from '../../../../../src/host/tools/web/webFetch';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 'test-session-title',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  };
}

function makeLegacyCtx(): LegacyToolContext {
  return {
    workingDirectory: process.cwd(),
    requestPermission: async () => true,
  };
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

describe('WebFetch and web_fetch HTML <title> preservation (real htmlUtils)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves <title> outside Content: and sets meta.title when HTML has a title', async () => {
    fetchDocumentMock.mockResolvedValue({
      content: '<!doctype html><html><head><title>Quarterly Report</title></head><body><main><p>Revenue grew 18% year over year across all segments.</p></main></body></html>',
      contentType: 'text/html; charset=utf-8',
      finalUrl: 'https://example.com/q4',
      crossDomainRedirect: false,
      statusCode: 200,
      fromCache: false,
    });

    const ctx = makeCtx({
      modelCallback: async () => 'Summary of body metrics without repeating any heading or document title.',
    });

    const unifiedHandler = await webFetchUnifiedModule.createHandler();
    const unifiedRes = await unifiedHandler.execute(
      { action: 'fetch', url: 'https://example.com/q4', prompt: 'summarize metrics and report title' },
      ctx,
      allowAll,
    );

    expect(unifiedRes.ok).toBe(true);
    if (unifiedRes.ok) {
      expect(unifiedRes.output).toContain(
        'Fetched content from: https://example.com/q4\nTitle: Quarterly Report\nPrompt: summarize metrics and report title\n\nContent:\n',
      );
      expect(unifiedRes.meta?.title).toBe('Quarterly Report');
    }

    const legacyModuleHandler = await webFetchModule.createHandler();
    const legacyModuleRes = await legacyModuleHandler.execute(
      { url: 'https://example.com/q4', prompt: 'summarize metrics and report title' },
      ctx,
      allowAll,
    );

    expect(legacyModuleRes.ok).toBe(true);
    if (legacyModuleRes.ok) {
      expect(legacyModuleRes.output).toContain(
        'Fetched content from: https://example.com/q4\nTitle: Quarterly Report\nPrompt: summarize metrics and report title\n\nContent:\n',
      );
    }
  });

  it('collapses whitespace and caps <title> at 300 characters', async () => {
    const longSuffix = 'x'.repeat(320);
    fetchDocumentMock.mockResolvedValue({
      content: `<html><head><title>\n  Quarterly \t  Report   ${longSuffix}  \n</title></head><body><p>Body text</p></body></html>`,
      contentType: 'text/html',
      finalUrl: 'https://example.com/long',
      crossDomainRedirect: false,
      statusCode: 200,
      fromCache: false,
    });

    const expectedTitle = `Quarterly Report ${longSuffix}`.slice(0, 300);
    const unifiedHandler = await webFetchUnifiedModule.createHandler();
    const unifiedRes = await unifiedHandler.execute(
      { url: 'https://example.com/long', prompt: 'get title' },
      makeCtx(),
      allowAll,
    );

    expect(unifiedRes.ok).toBe(true);
    if (unifiedRes.ok) {
      expect(unifiedRes.meta?.title).toBe(expectedTitle);
      expect((unifiedRes.meta?.title as string).length).toBe(300);
      expect(unifiedRes.output).toContain(`Fetched content from: https://example.com/long\nTitle: ${expectedTitle}\nPrompt: get title`);
    }
  });

  it('emits Title: (none) and meta.title=null when <title> is absent or empty', async () => {
    for (const html of [
      '<html><body><p>Page without a head or title element</p></body></html>',
      '<html><head><title>   \n\t  </title></head><body><svg><title>Icon</title></svg><p>Empty title</p></body></html>',
    ]) {
      fetchDocumentMock.mockResolvedValueOnce({
        content: html,
        contentType: 'text/html',
        finalUrl: 'https://example.com/untitled',
        crossDomainRedirect: false,
        statusCode: 200,
        fromCache: false,
      });

      const unifiedHandler = await webFetchUnifiedModule.createHandler();
      const unifiedRes = await unifiedHandler.execute(
        { url: 'https://example.com/untitled', prompt: 'read page' },
        makeCtx(),
        allowAll,
      );

      expect(unifiedRes.ok).toBe(true);
      if (unifiedRes.ok) {
        expect(unifiedRes.output).toContain(
          'Fetched content from: https://example.com/untitled\nTitle: (none)\nPrompt: read page\n\nContent:\n',
        );
        expect(unifiedRes.meta?.title).toBeNull();
      }
    }

    fetchDocumentMock.mockResolvedValueOnce({
      content: '<html><body><p>Page without title for web_fetch</p></body></html>',
      contentType: 'text/html',
      finalUrl: 'https://example.com/untitled',
      crossDomainRedirect: false,
      statusCode: 200,
      fromCache: false,
    });

    const legacyModuleHandler = await webFetchModule.createHandler();
    const legacyModuleRes = await legacyModuleHandler.execute(
      { url: 'https://example.com/untitled', prompt: 'read page' },
      makeCtx(),
      allowAll,
    );

    expect(legacyModuleRes.ok).toBe(true);
    if (legacyModuleRes.ok) {
      expect(legacyModuleRes.output).toContain(
        'Fetched content from: https://example.com/untitled\nTitle: (none)\nPrompt: read page\n\nContent:\n',
      );
    }
  });

  it('leaves JSON and markdown paths unchanged (no Title: line)', async () => {
    const unifiedHandler = await webFetchUnifiedModule.createHandler();
    const legacyModuleHandler = await webFetchModule.createHandler();

    fetchDocumentMock.mockResolvedValue({
      content: '{"status":"ok"}',
      contentType: 'application/json',
      finalUrl: 'https://example.com/data.json',
      crossDomainRedirect: false,
      statusCode: 200,
      fromCache: false,
    });

    const jsonUnified = await unifiedHandler.execute(
      { url: 'https://example.com/data.json', prompt: 'read json' },
      makeCtx(),
      allowAll,
    );
    expect(jsonUnified.ok).toBe(true);
    if (jsonUnified.ok) {
      expect(jsonUnified.output).not.toContain('Title:');
      expect(jsonUnified.meta?.title).toBeUndefined();
    }

    const jsonLegacy = await legacyModuleHandler.execute(
      { url: 'https://example.com/data.json', prompt: 'read json' },
      makeCtx(),
      allowAll,
    );
    expect(jsonLegacy.ok).toBe(true);
    if (jsonLegacy.ok) {
      expect(jsonLegacy.output).not.toContain('Title:');
    }

    fetchDocumentMock.mockResolvedValue({
      content: '# Documentation\n\nMarkdown content here.',
      contentType: 'text/markdown',
      finalUrl: 'https://react.dev/learn',
      crossDomainRedirect: false,
      statusCode: 200,
      fromCache: false,
    });

    const mdUnified = await unifiedHandler.execute(
      { url: 'https://react.dev/learn', prompt: 'read docs' },
      makeCtx(),
      allowAll,
    );
    expect(mdUnified.ok).toBe(true);
    if (mdUnified.ok) {
      expect(mdUnified.output).not.toContain('Title:');
      expect(mdUnified.meta?.title).toBeUndefined();
    }

    const mdLegacy = await legacyModuleHandler.execute(
      { url: 'https://react.dev/learn', prompt: 'read docs' },
      makeCtx(),
      allowAll,
    );
    expect(mdLegacy.ok).toBe(true);
    if (mdLegacy.ok) {
      expect(mdLegacy.output).not.toContain('Title:');
    }
  });

  it('reports failure when fetchDocument rejects with private-address block or timeout', async () => {
    const unifiedHandler = await webFetchUnifiedModule.createHandler();
    const legacyModuleHandler = await webFetchModule.createHandler();

    const privateBlockErr = new Error(
      'web_fetch blocked: 127.0.0.1 is a private, loopback, link-local or cloud-metadata address. web_fetch only reaches public internet URLs.',
    );
    fetchDocumentMock.mockRejectedValue(privateBlockErr);

    const unifiedBlocked = await unifiedHandler.execute(
      { url: 'http://127.0.0.1:8080/internal', prompt: 'read title' },
      makeCtx(),
      allowAll,
    );
    expect(unifiedBlocked.ok).toBe(false);
    if (!unifiedBlocked.ok) {
      expect(unifiedBlocked.error).toContain('private');
    }

    const moduleBlocked = await legacyModuleHandler.execute(
      { url: 'http://127.0.0.1:8080/internal', prompt: 'read title' },
      makeCtx(),
      allowAll,
    );
    expect(moduleBlocked.ok).toBe(false);
    if (!moduleBlocked.ok) {
      expect(moduleBlocked.error).toContain('private');
    }

    const legacyToolBlocked = await webFetchTool.execute(
      { url: 'http://127.0.0.1:8080/internal', prompt: 'read title' },
      makeLegacyCtx(),
    );
    expect(legacyToolBlocked.success).toBe(false);
    expect(legacyToolBlocked.error).toContain('private');

    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    fetchDocumentMock.mockRejectedValue(timeoutErr);

    const unifiedTimeout = await unifiedHandler.execute(
      { url: 'https://slow.example.com/report', prompt: 'read title' },
      makeCtx(),
      allowAll,
    );
    expect(unifiedTimeout.ok).toBe(false);
    if (!unifiedTimeout.ok) {
      expect(unifiedTimeout.error).toContain('timeout');
    }

    const moduleTimeout = await legacyModuleHandler.execute(
      { url: 'https://slow.example.com/report', prompt: 'read title' },
      makeCtx(),
      allowAll,
    );
    expect(moduleTimeout.ok).toBe(false);
    if (!moduleTimeout.ok) {
      expect(moduleTimeout.error).toContain('timeout');
    }

    const legacyToolTimeout = await webFetchTool.execute(
      { url: 'https://slow.example.com/report', prompt: 'read title' },
      makeLegacyCtx(),
    );
    expect(legacyToolTimeout.success).toBe(false);
    expect(legacyToolTimeout.error).toContain('timeout');
  });
});

// Supply the assistant turn explicitly. The same successful fetch can be part of
// an unfinished request, so the marker must be independent of the tool result.
class FetchRun extends TaskManager {
  override async startBackgroundTask(taskId: string, sessionId: string): Promise<void> {
    this.emit('task_started', { type: 'task_started', sessionId, data: { taskId } });
  }
}

describe.each([webFetchUnifiedModule, webFetchModule])('$schema.name background task', (tool) => {
  it.each([
    ['title', 'done', 'completed'],
    ['title', 'partial', 'failed'],
    ['blocked', 'failed', 'failed'],
    ['timeout', 'failed', 'failed'],
  ] as const)('projects %s with assistant outcome %s as %s', async (scenario, outcome, expected) => {
    const manager = new FetchRun();
    const center = new SessionCommandCenter(manager, {
      projectTerminalResult: async () => {},
      wakeForegroundBrain: async () => {},
    });
    const sessionId = crypto.randomUUID();
    const url = scenario === 'blocked' ? 'http://127.0.0.1/internal' : 'https://example.com/q4';
    const prompt = outcome === 'partial' ? 'Report the title and author' : 'Report the title';
    try {
      const spawned = await center.spawn({
        sessionId, prompt, title: prompt, shortName: 'Report', laneKey: 'fetch', submissionKey: 'report',
        workspaceScope: createWorkspaceScope('fetch', [
          { sourceId: 'primary', role: 'primary', path: '/tmp/fetch-fixture', access: 'read_write' },
        ]),
      });
      if (spawned.outcome !== 'started') throw new Error(spawned.outcome);
      const taskId = spawned.task.id;
      const ledger = getBackgroundTaskLedger();
      expect(ledger.getTask(taskId)?.status).toBe('running');
      if (scenario === 'title') {
        fetchDocumentMock.mockResolvedValueOnce({
          content: '<html><head><title>Quarterly Report</title></head><body>Revenue rose.</body></html>',
          contentType: 'text/html', finalUrl: url, crossDomainRedirect: false, statusCode: 200, fromCache: false,
        });
      } else {
        fetchDocumentMock.mockRejectedValueOnce(scenario === 'blocked'
          ? new Error('web_fetch blocked: 127.0.0.1 is a private, loopback, link-local or cloud-metadata address.')
          : new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      }
      const args = { url, prompt };
      const result = await (await tool.createHandler()).execute(args, makeCtx({ sessionId, runId: taskId }), allowAll);
      expect(result.ok).toBe(scenario === 'title');
      if (result.ok) expect(result.output).toContain('\nTitle: Quarterly Report\n');
      else expect(result.error).toContain(scenario === 'blocked' ? 'private' : 'timeout');

      const reply = outcome === 'failed' ? 'Could not fetch the page.'
        : outcome === 'partial' ? 'Quarterly Report. The author is missing.' : 'Quarterly Report';
      const finalText = `${TASK_OUTCOME_MARKER}${JSON.stringify({ status: outcome })}\n${reply}`;
      const terminal = resolveBackgroundRunTerminal({
        messages: [
          { id: 'call', role: 'assistant', content: '', timestamp: 1,
            toolCalls: [{ id: 'fetch', name: tool.schema.name, arguments: args }] },
          { id: 'result', role: 'tool', content: '', timestamp: 2, toolResults: [{
            toolCallId: 'fetch', success: result.ok, metadata: result.meta,
            ...(result.ok ? { output: result.output } : { error: result.error }),
          }] },
          { id: 'reply', role: 'assistant', content: finalText, timestamp: 3 },
        ],
        finalText, sessionId, artifactCount: 0, workingDirectory: process.cwd(), locale: 'en',
      });
      manager.emit(terminal.type, { ...terminal, sessionId, data: { ...terminal.data, taskId } });
      await vi.waitFor(() => expect(ledger.getTask(taskId)?.status).toBe(expected));
      expect(center.list(sessionId)[0]).toMatchObject({ id: taskId, status: expected, outcome: { status: outcome } });
    } finally {
      center.dispose();
      resetBackgroundTaskLedgerForTest();
    }
  });
});
