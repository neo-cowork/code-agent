import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFile } from 'child_process';
import { promisify } from 'util';

const configState = vi.hoisted(() => ({ language: 'zh' }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: configState.language } }) }),
}));

import { describeAppleScriptFailure, sharedAppleScriptHandlers } from '../../../src/host/connectors/native/osascript';
import { AwaitingAutomationPermission, isAppleScriptFailure } from '../../../src/host/connectors/native/appleScriptFailure';
import { NATIVE_APP_NAMES } from '../../../src/host/connectors/native/appNames';

const SCRIPT = 'tell application "Mail"\nset x to every mailbox\nend tell';
const FORBIDDEN = /osascript|Command failed|tell application|every mailbox/;

function execError(stderr: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`Command failed: osascript -e ${SCRIPT}\n${stderr}`), { stderr, ...extra });
}

describe('describeAppleScriptFailure', () => {
  beforeEach(() => { configState.language = 'zh'; });

  const cases: Array<[string, Error, string, RegExp, RegExp]> = [
    ['-1743', execError('Not authorized to send Apple events to Mail. (-1743)'), 'not_authorized', /系统设置.*自动化/, /System Settings > Privacy & Security > Automation/],
    ['-1728', execError('Mail got an error: Can\'t get mailbox "INBOX". (-1728)'), 'not_found', /检查对应账户/, /Check that the account/],
    ['timeout', execError('', { killed: true, signal: 'SIGTERM' }), 'timeout', /响应超时，请稍后重试/, /did not respond in time\. Please try again later/],
    ['unknown', execError('syntax error (-2741)', { code: 1 }), 'read_failed', /读取失败，请稍后重试/, /Read failed, please try again later/],
  ];

  it.each(cases)('maps %s to a distinct plain reason (zh + en)', (_n, err, code, zh, en) => {
    const a = describeAppleScriptFailure('Mail', err);
    expect(a.code).toBe(code);
    expect(a.message).toMatch(zh);
    expect(a.message).not.toMatch(FORBIDDEN);
    configState.language = 'en';
    const b = describeAppleScriptFailure('Mail', err);
    expect(b.message).toMatch(en);
    expect(b.message).not.toMatch(FORBIDDEN);
    expect(b.message).not.toBe(a.message);
  });

  it('recognizes an unanswered dialog without exposing timeout wording or the script', () => {
    const failure = new AwaitingAutomationPermission();
    expect(isAppleScriptFailure(failure)).toBe(true);
    for (const [lang, nextStep] of [['zh', /授权提示.*再问一次/], ['en', /Answer the macOS dialog, then ask again/]] as const) {
      configState.language = lang;
      const result = describeAppleScriptFailure(NATIVE_APP_NAMES.mail, failure);
      expect(result.code).toBe('awaiting_permission');
      expect(result.message).toMatch(nextStep);
      expect(result.message).not.toMatch(/timeout|did not respond|超时|osascript/i);
    }
  });

  it('never treats an ordinary timeout as denied even if the failed command echoes permission wording', () => {
    const timeout = Object.assign(new Error('Command failed: request text contained -1743'), { killed: true, stderr: '' });
    expect(describeAppleScriptFailure('Mail', timeout).code).toBe('timeout');
  });

  it('treats ETIMEDOUT code as timeout', () => {
    expect(describeAppleScriptFailure('Mail', Object.assign(new Error('x'), { code: 'ETIMEDOUT' })).code).toBe('timeout');
  });

  it('reads the denial from stderr, not from the echoed command line', () => {
    const echo = Object.assign(new Error('Command failed: osascript -e say "not authorized"'), { stderr: '' });
    expect(describeAppleScriptFailure('Mail', echo).code).toBe('read_failed');
  });

  it('classifies a Photos failure from its error number although the album name in the diagnostic says "not authorized"', () => {
    const stderr = '34:96: execution error: Photos got an error: Can’t get album whose name = "Test album not authorized -1728". (-1728)';
    const notFound = Object.assign(new Error(`Command failed: osascript -e ${SCRIPT}\n${stderr}`), { stderr });
    expect(describeAppleScriptFailure(NATIVE_APP_NAMES.photos, notFound).code).toBe('not_found');
    const denied = execError('Not authorized to send Apple events to Photos. (-1743)');
    expect(describeAppleScriptFailure(NATIVE_APP_NAMES.photos, denied).code).toBe('not_authorized');
  });

  it('names only mailboxes and accounts when Mail cannot get a mailbox, under either label form', () => {
    const notFound = execError('Mail got an error: Can’t get mailbox "Missing test mailbox". (-1728)');
    const mail = describeAppleScriptFailure('Mail', notFound);
    expect(mail.code).toBe('not_found');
    expect(mail.message).toBe('Mail 找不到指定的邮箱或账户：请在 Mail 应用中检查对应账户和邮箱是否存在。');
    configState.language = 'en';
    expect(describeAppleScriptFailure('Mail', notFound).message)
      .toBe('Mail could not find the requested mailbox or account. Check that the account and mailbox exist in the Mail app.');
    // The connector page passes the localized app name; it is still the Mail app.
    configState.language = 'zh';
    expect(describeAppleScriptFailure(NATIVE_APP_NAMES.mail, notFound).message)
      .toBe('邮件 找不到指定的邮箱或账户：请在 邮件 应用中检查对应账户和邮箱是否存在。');
    // Other apps keep the shared sentence.
    expect(describeAppleScriptFailure('Reminders', notFound).message).toContain('找不到指定的邮箱/账户/日历');
  });

  it('adds range and calendar guidance only for Calendar list_events timeouts', () => {
    const timeout = execError('', { killed: true, signal: 'SIGTERM' });
    const mail = describeAppleScriptFailure('Mail', timeout);
    expect(mail.message).not.toMatch(/calendar|日历|缩小查询时间范围|Narrow the date range/);

    const calendar = describeAppleScriptFailure('Calendar', timeout, { timeoutContext: 'calendar_list_events' });
    expect(calendar.message).toMatch(/响应超时.*缩小查询时间范围.*calendar/);
    configState.language = 'en';
    expect(describeAppleScriptFailure('Calendar', timeout, { timeoutContext: 'calendar_list_events' }).message)
      .toMatch(/did not respond in time \(timeout\).*Narrow the date range or pass a specific calendar name/);
  });

  it('gives cautious list-reminders timeout guidance in zh and en without claiming an unmeasured cause', () => {
    const timeout = execError('', { killed: true, signal: 'SIGTERM' });
    const zh = describeAppleScriptFailure('Reminders', timeout, { timeoutContext: 'list_reminders' });
    expect(zh.code).toBe('timeout');
    expect(zh.message).toMatch(/读取提醒超时.*打开 Reminders.*授权提示.*列表名称.*减少读取条数/);
    expect(zh.message).not.toMatch(FORBIDDEN);
    configState.language = 'en';
    const en = describeAppleScriptFailure('Reminders', timeout, { timeoutContext: 'list_reminders' });
    expect(en.message).toMatch(/took too long to read reminders.*pending permission prompt.*specific list name or a lower limit/);
    expect(en.message).not.toMatch(FORBIDDEN);
    const denied = describeAppleScriptFailure('Reminders', execError('(-1743)'), { timeoutContext: 'list_reminders' });
    expect(denied.code).toBe('not_authorized');
    expect(denied.message).toMatch(/access was denied.*System Settings/);
    expect(denied.message).not.toMatch(FORBIDDEN);
  });

  it('distinguishes access-probe timeouts from denied access and slow reads (zh + en)', () => {
    const timeout = execError('', { killed: true, signal: 'SIGTERM' });
    const zh = describeAppleScriptFailure('Reminders', timeout, { timeoutContext: 'access_probe' });
    expect(zh.code).toBe('timeout');
    expect(zh.message).toBe('Reminders 的访问检查超时，尚未开始读取。请打开 Reminders，处理可能出现的授权提示，并在「系统设置 > 隐私与安全性 > 自动化」中确认已允许 Neo 控制 Reminders，然后重试。');
    expect(zh.message).not.toMatch(/未获授权|读取提醒超时/);
    expect(zh.message).not.toMatch(FORBIDDEN);
    configState.language = 'en';
    const en = describeAppleScriptFailure('Reminders', timeout, { timeoutContext: 'access_probe' });
    expect(en.code).toBe('timeout');
    expect(en.message).toBe('The Reminders access check timed out before anything was read. Open Reminders and respond to any permission prompt, check that Neo is allowed under System Settings > Privacy & Security > Automation, then try again.');
    expect(en.message).not.toMatch(/access was denied|took too long to read/i);
    expect(en.message).not.toMatch(FORBIDDEN);
    const denied = describeAppleScriptFailure('Reminders', execError('(-1743)'), { timeoutContext: 'access_probe' });
    expect(denied.code).toBe('not_authorized');
    expect(denied.message).toMatch(/access was denied.*System Settings/);
    expect(denied.message).not.toMatch(FORBIDDEN);
  });

  it('uses non-retry guidance for write timeouts', () => {
    const timeout = execError('', { killed: true, signal: 'SIGTERM' });
    const mail = describeAppleScriptFailure('Mail', timeout, { timeoutContext: 'write' });
    expect(mail.message).toMatch(/结果无法确认.*不要直接重试/);
    expect(mail.message).not.toMatch(/请稍后重试/);
    configState.language = 'en';
    expect(describeAppleScriptFailure('Calendar', timeout, { timeoutContext: 'write' }).message)
      .toMatch(/result could not be confirmed.*check Calendar before retrying/i);
    expect(describeAppleScriptFailure('Calendar', timeout, { timeoutContext: 'write' }).message)
      .not.toMatch(/Please try again later/);
  });

  it.runIf(process.platform === 'darwin')('stays clean for a genuine osascript exception', async () => {
    let caught: unknown;
    try {
      await promisify(execFile)('osascript', ['-e', 'this is not valid applescript (((']);
    } catch (e) { caught = e; }
    expect((caught as Error).message).toMatch(/Command failed/);
    const r = describeAppleScriptFailure('Mail', caught);
    expect(r.message).not.toMatch(/osascript|Command failed|tell application|applescript \(\(\(/i);
  });

  it.runIf(process.platform === 'darwin')('sharedAppleScriptHandlers sanitizeText replaces pipe, cr, lf, crlf, and tab with spaces', async () => {
    const lines = [
      ...sharedAppleScriptHandlers(),
      'return my sanitizeText("Ship" & return & linefeed & "PR" & linefeed & "urgent|today" & tab & "end")',
    ];
    const { stdout } = await promisify(execFile)('osascript', lines.flatMap((l) => ['-e', l]));
    expect(stdout.trim()).toBe('Ship PR urgent today end');
  });
});
