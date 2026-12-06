// Native Mail reads refused by macOS Automation (Apple events -1743) through both protocol dispatch paths.
// The connector and tool module are real; only the osascript process boundary is replaced with the real stderr.
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import type { ToolResult as ProtocolToolResult } from '../../../src/host/protocol/tools';
import { classifyEnvBlocker } from '../../../src/host/permissions/envAssist/classify';
import { withConnectorReconnectGuidance } from '../../../src/host/tools/dispatch/connectorReconnectGuidance';
import { executePocToolViaProtocol } from '../../../src/host/tools/dispatch/shadowAdapter';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { serializeToolResultsForModel } from '../../../src/host/tools/toolResultMessageContent';
import type { ToolContext, ToolExecutionResult } from '../../../src/host/tools/types';
import { MAILBOX_CONNECTOR_ID } from '../../../src/shared/constants';

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }));

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  return {
    ...original,
    execFile: Object.assign(original.execFile.bind(null), {
      [Symbol.for('nodejs.util.promisify.custom')]: (
        file: string,
        args: string[],
        options: unknown,
      ) => file === 'osascript'
        ? runProcess(file, args, options)
        : promisify(original.execFile)(file, args, options as import('child_process').ExecFileOptions),
    }),
  };
});

const DENIED = 'execution error: Not authorized to send Apple events to Mail. (-1743)';
const reads = [
  { id: 'mail-inbox-denied', args: { action: 'list_messages', mailbox: 'INBOX', limit: 3 } },
  { id: 'mail-mailboxes-denied', args: { action: 'list_mailboxes' } },
] as const;
const paths = ['resolver', 'adapter'] as const;

async function dispatch(path: string, id: string, args: Record<string, unknown>): Promise<ToolExecutionResult> {
  const requestPermission = vi.fn(async () => true);
  const abortSignal = new AbortController().signal;
  return path === 'resolver'
    ? getToolResolver().execute(mailSchema.name, args, {
      workingDirectory: process.cwd(), currentToolCallId: id, abortSignal, requestPermission,
    } as unknown as ToolContext)
    : executePocToolViaProtocol({ toolName: mailSchema.name, params: args, workingDirectory: process.cwd(), requestPermission, abortSignal });
}

describe.each(paths)('%s: native Mail read refused by macOS Automation', (path) => {
  const connectors = getConnectorRegistry();
  const registry = getProtocolRegistry();
  const alreadyRegistered = registry.has(mailSchema.name);

  beforeAll(() => {
    expect(connectors.get(MAILBOX_CONNECTOR_ID)).toBeUndefined();
    connectors.register(mailConnector);
    if (!alreadyRegistered) {
      registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
    }
  });

  afterAll(() => {
    connectors.unregister(mailConnector.id);
    if (!alreadyRegistered) registry.unregister(mailSchema.name);
  });

  beforeEach(() => {
    runProcess.mockReset();
    runProcess.mockImplementation(async (_file: string, scriptArgs: string[]) => {
      throw Object.assign(new Error(`Command failed: osascript ${scriptArgs.join(' ')}`), { stderr: DENIED });
    });
  });

  it.each(reads)('$id keeps the sanitized sentence as the stored error and adds only the model part', async ({ id, args }) => {
    const result = await dispatch(path, id, args);

    // list_messages first asks Mail to refresh (sync_before_read, refused the same way); the read still runs once.
    expect(runProcess.mock.calls).toEqual([
      ...(args.action === 'list_messages'
        ? [['osascript', expect.arrayContaining(['tell application "Mail"', 'synchronize with acc']), expect.any(Object)]]
        : []),
      ['osascript', expect.arrayContaining(['tell application "Mail"']), expect.any(Object)],
    ]);
    expect(result).toMatchObject({
      success: false,
      error: expect.stringMatching(/^Mail (?:未获授权：请在「系统设置 > 隐私与安全性 > 自动化」|access was denied\. Allow Neo under System Settings > Privacy & Security > Automation)/),
      metadata: { code: 'not_authorized' },
    });
    // No display override: the card folds the code and keeps its raw details. No Connectors-page exit, script or
    // model instruction in the text the card and the raw panel read.
    expect(result).not.toHaveProperty('userMessage');
    expect(result.error).not.toMatch(/Capability Hub|能力中心|reconnect|重新连接|Translate only that sentence|osascript|-1743/i);

    const guidance = result.metadata?.modelGuidance;
    expect(guidance).toContain(`“${result.error}”`);
    expect(guidance).toContain('do not send the user to the Connectors page');
    expect(guidance).toContain('connector authorization cannot be replaced with shell commands or background execution');
    // The permission decision still reads the machine code: the Mail permission card, not a reconnect.
    expect(classifyEnvBlocker({ toolName: mailSchema.name, result, sessionId: 'mail-denial', runId: 'run-denial' }))
      .toMatchObject({ class: 'perm_automation', target: { id: 'mail' } });
  });

  it('gives the model the guidance as output and the sanitized sentence as error', async () => {
    const { id, args } = reads[0];
    const result = await dispatch(path, id, args);

    const [modelResult] = JSON.parse(serializeToolResultsForModel([{ toolCallId: id, ...result }]));

    expect(modelResult).toMatchObject({
      toolCallId: id,
      success: false,
      error: result.error,
      output: result.metadata?.modelGuidance,
      metadata: { code: 'not_authorized' },
    });
    expect(modelResult).not.toHaveProperty('userMessage');
    expect(modelResult.metadata).not.toHaveProperty('modelGuidance');
  });
});

describe('the dispatch guidance wrapper', () => {
  it('is idempotent on a refused Mail read', async () => {
    const refused: ProtocolToolResult<string> = {
      ok: false,
      code: 'not_authorized',
      error: 'Mail access was denied. Allow Neo under System Settings > Privacy & Security > Automation, then try again.',
    };

    const first = withConnectorReconnectGuidance(mailSchema.name, refused);

    expect(first).toEqual({
      ...refused,
      meta: { modelGuidance: expect.stringContaining('do not send the user to the Connectors page') },
    });
    expect(withConnectorReconnectGuidance(mailSchema.name, first)).toEqual(first);
  });
});
