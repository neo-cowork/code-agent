import { describe, expect, it } from 'vitest';
import {
  formatUserFacingError,
  scrubUserFacingText,
  summarizeUserFacingError,
} from '../../../src/host/security/userFacingError';

describe('user-facing error boundary', () => {
  it('scrubs secrets, stack traces and local paths from user-facing summaries', () => {
    const error = new Error([
      'Request failed with token=sk-proj-' + 'a'.repeat(48),
      'at runSecretThing (/Users/linchen/private/app.ts:12:3)',
      'cookie=session-secret-value',
    ].join('\n'));

    const summary = summarizeUserFacingError(error, { surface: 'channel_reply' }).summary;

    expect(summary).not.toContain('sk-proj-');
    expect(summary).not.toContain('/Users/linchen');
    expect(summary).not.toContain('session-secret-value');
    expect(summary).not.toContain('at runSecretThing');
    expect(summary.length).toBeLessThanOrEqual(240);
  });

  it('formats a short summary plus local diagnostic hint', () => {
    const text = formatUserFacingError('GitHub token ghp_' + 'a'.repeat(36), {
      surface: 'desktop_notification',
    });

    expect(text).not.toContain('ghp_');
    expect(text).toContain('完整错误已保留在本机诊断日志中');
  });

  it('scrubs notification text directly', () => {
    const scrubbed = scrubUserFacingText('failed at /private/tmp/file.log with Authorization: Bearer secret-token-value');
    expect(scrubbed).not.toContain('/private/tmp/file.log');
    expect(scrubbed).not.toContain('secret-token-value');
  });

  it('preserves a home-relative path containing a tmp directory', () => {
    const text = '需要授权：~/work/tmp/记账.csv';
    expect(scrubUserFacingText(text)).toBe(text);
  });

  it.each([
    ['/Users/x/a', '[path hidden]'],
    ['/tmp/x', '[path hidden]'],
    ['/var/folders/..', '[path hidden]'],
    ['/home/x', '[path hidden]'],
    ['see /tmp/x', 'see [path hidden]'],
    ['已保存到/tmp/x', '已保存到[path hidden]'],
  ])('hides the absolute path in %s', (text, expected) => {
    expect(scrubUserFacingText(text)).toBe(expected);
  });

  it.each([
    ['/System/Volumes/Data/Users/alice/secret.txt', '/System/Volumes/Data[path hidden]'],
    ['/Volumes/Backup/Users/john.doe/x.txt', '/Volumes/Backup[path hidden]'],
    ['/Volumes/移动硬盘/Users/alice/x.txt', '/Volumes/移动硬盘[path hidden]'],
    ['/mnt/x/home/alice/notes.md', '/mnt/x[path hidden]'],
    ['/opt/data/tmp/build-1/out.log', '/opt/data[path hidden]'],
  ])('hides the system directory nested in %s', (text, expected) => {
    expect(scrubUserFacingText(text)).toBe(expected);
  });

  it('hides a nested home directory in a channel error summary', () => {
    const { summary } = summarizeUserFacingError(
      new Error('ENOENT: no such file or directory, open /System/Volumes/Data/Users/alice/secret.txt'),
      { surface: 'channel_reply' },
    );
    expect(summary).toBe('ENOENT: no such file or directory, open /System/Volumes/Data[path hidden]');
  });
});
