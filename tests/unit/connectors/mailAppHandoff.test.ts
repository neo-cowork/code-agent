import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const script = vi.hoisted(() => ({ calls: [] as string[], stdout: 'true' }));
vi.mock('child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>();
  return { ...cp, execFile(command: string, args: string[], options: object, callback: (err: null, data: object) => void) {
    if (command !== 'osascript') return cp.execFile(command, args, options, callback as never);
    script.calls.push(args.join('\n'));
    callback(null, { stdout: script.stdout, stderr: '' });
  } };
});

const register = !getProtocolRegistry().has('mail_send');
beforeAll(() => {
  if (register) getProtocolRegistry().register(mailSendSchema, async () =>
    (await import('../../../src/host/tools/modules/connectors/mailSend')).mailSendModule);
  getConnectorRegistry().register(mailConnector);
});
afterAll(() => {
  getConnectorRegistry().unregister('mail');
  if (register) getProtocolRegistry().unregister('mail_send');
});
let folder: string;
let task: string;
beforeEach(() => {
  script.calls.length = 0;
  script.stdout = 'true';
  folder = mkdtempSync(join(tmpdir(), 'mail-process-'));
  task = join(folder, 'task');
  mkdirSync(task);
  writeFileSync(join(folder, 'report.txt'), 'decoy');
  writeFileSync(join(task, 'report.txt'), 'task');
  vi.spyOn(process, 'cwd').mockReturnValue(folder);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetPermissionModeManager();
  rmSync(folder, { recursive: true, force: true });
});
const message = { to: ['review@acme.com'], subject: 'Report', content: 'Weekly report' };
async function send(attachments: string[]) {
  const approve = vi.fn(async () => ({ approved: true, approvalSource: 'user' as const }));
  const executor = new ToolExecutor({ workingDirectory: task, forcePermissionHandler: true, requestPermission: approve });
  executor.setAuditEnabled(false);
  const result = await executor.execute('mail_send', { ...message, attachments }, {
    sessionId: 'report', currentToolCallId: 'send-report',
  });
  expect(approve).toHaveBeenCalledOnce();
  return result;
}

it('① ToolExecutor sends only the task report.txt to the Mail script and reports a hand-off', async () => {
  const result = await send(['report.txt']);
  expect(script.calls).toHaveLength(1);
  expect(script.calls[0]).toContain(join(task, 'report.txt'));
  expect(script.calls[0]).not.toContain(join(folder, 'report.txt'));
  expect(script.calls[0]).toContain('return (send newMessage)');
  const delivery = { sent: false, deliveryState: 'handed_off', connector: 'mail' };
  expect(result).toMatchObject({ success: true, metadata: {
    ...delivery, artifact: { role: 'receipt', metadata: delivery },
  } });
  expect(result.output).toMatch(/不要声称邮件已发出|Do not claim the email was sent/);
});
it.each([['report.txt', 'missing.txt'], ['a.txt', 'b.txt']])('② %s + %s refuses the entire email with zero launches', async (first, second) => {
  const result = await send([first, second]);
  expect(script.calls).toHaveLength(0);
  expect(result.success).toBe(false);
  expect(result.error).toContain(second);
  if (first !== 'report.txt') expect(result.error).toContain(first);
  expect(result.metadata?.deliveryState).toBeUndefined();
  expect(result.metadata?.artifact).toMatchObject({ metadata: { success: false } });
});
it('② connector refuses relative paths, directories and missing files without launching', async () => {
  for (const file of ['report.txt', task, join(task, 'gone')]) {
    await expect(mailConnector.execute('send_message', { ...message, attachments: [file] }))
      .rejects.toMatchObject({ code: 'MAIL_ATTACHMENT_UNAVAILABLE' });
  }
  expect(script.calls).toHaveLength(0);
});
it.each([['false', 'MAIL_SEND_REFUSED'], ['', 'MAIL_SEND_UNKNOWN'], ['Report', 'MAIL_SEND_UNKNOWN']])(
  '③ script "%s" fails once with %s', async (stdout, code) => {
    script.stdout = stdout;
    const result = await send([]);
    expect(script.calls).toHaveLength(1);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/发件箱和已发送|Outbox and Sent/);
    expect(result.metadata?.deliveryState).toBeUndefined();
    await expect(mailConnector.execute('send_message', message)).rejects.toMatchObject({ code });
  });
