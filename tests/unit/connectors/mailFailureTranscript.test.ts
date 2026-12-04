import { writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { buildCanUseToolFromLegacy, buildProtocolContext } from '../../../src/host/tools/dispatch/shadowAdapter';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import type { ToolResult } from '../../../src/shared/contract';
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

const cases = [
  {
    id: 'mail-inbox-denied',
    args: { action: 'list_messages', mailbox: 'INBOX', limit: 3 },
    scriptLine: 'set targetMailbox to mailbox "INBOX"',
    stderr: 'execution error: Not authorized to send Apple events to Mail. (-1743)',
    code: 'not_authorized',
  },
  {
    id: 'mail-mailboxes-denied',
    args: { action: 'list_mailboxes' },
    scriptLine: 'repeat with box in every mailbox of acc',
    stderr: 'execution error: Not authorized to send Apple events to Mail. (-1743)',
    code: 'not_authorized',
  },
  {
    id: 'mail-missing-mailbox',
    args: { action: 'list_messages', mailbox: 'Missing test mailbox', limit: 3 },
    scriptLine: 'set targetMailbox to mailbox "Missing test mailbox"',
    stderr: 'execution error: Mail got an error: Can’t get mailbox "Missing test mailbox". (-1728)',
    code: 'not_found',
  },
];

const transcripts: { call: { id: string; name: string; arguments: Record<string, unknown> }; result: ToolResult }[] = [];

describe('Native Mail failure transcripts through the registered resolver', () => {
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
    const exportPath = process.env.NEO_MAIL_FAILURE_TRANSCRIPT;
    if (exportPath && transcripts.length === cases.length) {
      writeFileSync(exportPath, JSON.stringify(transcripts, null, 2));
    }
  });

  it.each(cases)('$id dispatches $args.action and normalizes $code', async ({ id, args, scriptLine, stderr, code }) => {
    runProcess.mockReset();
    runProcess.mockImplementation(async (_file: string, scriptArgs: string[]) => {
      throw Object.assign(new Error(`Command failed: osascript ${scriptArgs.join(' ')}`), { stderr });
    });
    const legacyCtx = {
      workingDirectory: process.cwd(),
      currentToolCallId: id,
      abortSignal: new AbortController().signal,
      requestPermission: async () => true,
    };
    const normalized = await getToolResolver().execute(mailSchema.name, args, legacyCtx);

    expect(runProcess).toHaveBeenCalledExactlyOnceWith('osascript', expect.arrayContaining([
      'tell application "Mail"',
      scriptLine,
    ]), expect.any(Object));
    expect(normalized).toMatchObject({ success: false, metadata: { code } });
    expect(normalized.error).not.toMatch(/osascript|targetMailbox|-1743|-1728|execution error/);
    const handler = await registry.resolve(mailSchema.name);
    const moduleResult = await handler.execute(
      args,
      buildProtocolContext({ workingDirectory: legacyCtx.workingDirectory, legacyCtx }),
      buildCanUseToolFromLegacy(legacyCtx, mailSchema.name),
    );
    expect(moduleResult).toMatchObject({
      ok: false,
      code,
      error: code === 'not_authorized'
        ? expect.stringMatching(/Mail.*(?:隐私与安全性 > 自动化|Privacy & Security > Automation)/)
        : expect.stringMatching(/Mail.*(?:找不到指定的邮箱|could not find the requested mailbox)/),
    });
    if (code === 'not_found') expect(normalized.error).toBe(!moduleResult.ok && moduleResult.error);
    // Keep the resolver result verbatim. The separately executed module result diagnoses
    // differences introduced by dispatch and must never be used as the transcript result.

    const result = { toolCallId: id, ...normalized };
    transcripts.push({ call: { id, name: mailSchema.name, arguments: args }, result });
    if (process.env.NEO_MAIL_FAILURE_TRANSCRIPT) {
      console.log(JSON.stringify({ action: args.action, stderr, moduleResult, tool_results: [result] }));
    }
  });
});
