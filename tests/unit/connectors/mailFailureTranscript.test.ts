import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { buildCanUseToolFromLegacy, buildProtocolContext } from '../../../src/host/tools/dispatch/shadowAdapter';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { serializeToolResultsForModel } from '../../../src/host/tools/toolResultMessageContent';
import { getConfigService } from '../../../src/host/services/core/configService';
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

interface Entry {
  call: { id: string; name: string; arguments: Record<string, unknown> };
  result: ToolResult;
}

// The host writes its sentence in the host UI language; the Web replay matches each renderer language to it.
const hostLanguages = ['zh', 'en'] as const;
const transcripts: Record<(typeof hostLanguages)[number], Entry[]> = { zh: [], en: [] };
const directory = process.env.NEO_MAIL_FAILURE_TRANSCRIPT;

describe.each(hostLanguages)('host language %s: native Mail failure transcripts through the registered resolver', (language) => {
  const connectors = getConnectorRegistry();
  const registry = getProtocolRegistry();
  const alreadyRegistered = registry.has(mailSchema.name);

  beforeAll(async () => {
    expect(connectors.get(MAILBOX_CONNECTOR_ID)).toBeUndefined();
    await getConfigService().updateSettings({ ui: { ...getConfigService().getSettings().ui, language } });
    connectors.register(mailConnector);
    if (!alreadyRegistered) {
      registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
    }
  });

  afterAll(() => {
    connectors.unregister(mailConnector.id);
    if (!alreadyRegistered) registry.unregister(mailSchema.name);
    if (directory && transcripts[language].length === cases.length) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, `${language}.json`), JSON.stringify(transcripts[language], null, 2));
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

    // list_messages first asks Mail to refresh (sync_before_read, refused the same way); the read still runs once.
    expect(runProcess.mock.calls).toEqual([
      ...(args.action === 'list_messages'
        ? [['osascript', expect.arrayContaining(['tell application "Mail"', 'synchronize with acc']), expect.any(Object)]]
        : []),
      ['osascript', expect.arrayContaining([
        'tell application "Mail"',
        scriptLine,
      ]), expect.any(Object)],
    ]);
    expect(normalized).toMatchObject({ success: false, metadata: { code } });
    expect(normalized).not.toHaveProperty('userMessage');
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
        : expect.stringMatching(/Mail.*(?:找不到指定的邮箱或账户|could not find the requested mailbox or account)/),
    });
    // The stored error is the module's sanitized sentence for every code: dispatch adds nothing the card reads.
    expect(normalized.error).toBe(moduleResult.ok ? undefined : moduleResult.error);
    const guidance = normalized.metadata?.modelGuidance;
    if (code === 'not_authorized') {
      expect(guidance).toContain(`“${normalized.error}”`);
      expect(guidance).toContain('do not send the user to the Connectors page');
      // What the model reads: the guidance as output, the sanitized sentence as error, no guidance left in metadata.
      const [modelResult] = JSON.parse(serializeToolResultsForModel([{ toolCallId: id, ...normalized }]));
      expect(modelResult).toMatchObject({
        success: false, error: normalized.error, output: guidance, metadata: { code },
      });
      expect(modelResult.metadata).not.toHaveProperty('modelGuidance');
    } else {
      expect(guidance).toBeUndefined();
    }

    const result = { toolCallId: id, ...normalized };
    transcripts[language].push({ call: { id, name: mailSchema.name, arguments: args }, result });
    if (directory) {
      console.log(JSON.stringify({ language, action: args.action, stderr, moduleResult, tool_results: [result] }));
    }
  });
});
