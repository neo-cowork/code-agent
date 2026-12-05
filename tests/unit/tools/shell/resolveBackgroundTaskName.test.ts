import { describe, expect, it } from 'vitest';
import { resolveBackgroundTaskName } from '../../../../src/host/tools/shell/backgroundTasks';

const CURL = 'curl -s -m 5 -o /dev/null -w "%{http_code}\\n" http://127.0.0.1:8899/ ; echo "--done"';

describe('resolveBackgroundTaskName', () => {
  it.each(['npm', 'npm run preview', 'sandbox-exec -f /tmp/profile /bin/sh -c npm', 'Open /tmp/internal'])(
    'uses the preview purpose when the description is an internal command: %s',
    (description) => {
      expect(resolveBackgroundTaskName(description, 'npm run preview', 'en')).toBe('Local preview server');
    },
  );
  it('keeps a usable description', () => {
    expect(resolveBackgroundTaskName('检查 8899 端口', CURL, 'zh')).toBe('检查 8899 端口');
    expect(resolveBackgroundTaskName('Build', 'make all', 'en')).toBe('Build');
  });
  it('curl title from feedback FB-1171 => host:port, never the raw command', () => {
    const name = resolveBackgroundTaskName(undefined, CURL);
    expect(name).toBe('127.0.0.1:8899');
    expect(name).not.toContain('curl');
  });
  it('multi-line script => generic title', () => {
    expect(resolveBackgroundTaskName('line1\nline2', 'cd /tmp/x && ./scripts/run-tests.sh --all\necho done')).toBe('后台命令');
  });
  it('python http.server => local preview', () => {
    expect(resolveBackgroundTaskName('', 'python3 -m http.server 8899')).toBe('本地预览服务');
  });
  it('skips sudo/env wrappers', () => {
    expect(resolveBackgroundTaskName(undefined, 'sudo env FOO=1 /usr/local/bin/node server.js')).toBe('后台命令');
  });
  it('empty command => generic name', () => {
    expect(resolveBackgroundTaskName(undefined, '', 'zh')).toBe('后台命令');
  });
  it('>60-char description is not used', () => {
    const name = resolveBackgroundTaskName('x'.repeat(61), 'npm run dev -- --port 3000');
    expect(name).toBe('本地预览服务');
  });
  it.each([
    ['sudo -u nobody env -u SECRET /usr/bin/python3 -m http.server 8899', '本地预览服务'],
    ['sandbox-exec -f /tmp/profile.sb /bin/sh -c "python3 -m http.server 8899"', '本地预览服务'],
    ['sandbox-exec -f /tmp/profile.sb /usr/local/bin/python3 -m http.server 8899', '本地预览服务'],
    ['# service check\ncd /tmp\npython3 -m http.server 8899\necho done', '本地预览服务'],
    ['node prepare.cjs && npm run preview', '本地预览服务'],
    ['cd "/tmp/a;b" && ./scripts/check.sh 2>/tmp/result | cat; echo done', '后台命令'],
    ['echo done', '后台命令'],
    ['curl https://user:password@example.test:8899/private?token=hidden', 'example.test:8899'],
    ['curl http://example.test:8899; echo done', 'example.test:8899'],
  ])('derives a target without wrapper arguments or command tails: %s', (command, name) => {
    expect(resolveBackgroundTaskName(undefined, command, 'zh')).toBe(name);
  });
  it('omits an executable basename even when it is a long script name', () => {
    expect(resolveBackgroundTaskName(undefined, './' + 'x'.repeat(80))).toBe('后台命令');
  });

  it.each([
    ['sudo sandbox-exec -f /tmp/profile.sb /bin/cp -p "/tmp/draft one.txt" /tmp/archive/', 'Copy draft one.txt to archive'],
    ['mv -- -report.txt /tmp/archive/', 'Move -report.txt to archive'],
    ['cp -S .bak source /tmp/archive/', 'Copy source to archive'],
    ['cp --target-directory=/tmp/archive source', 'Background command'],
    ['mv -vt /tmp/archive source', 'Background command'],
    ['cp source other /tmp/archive/', 'Background command'],
    ...['$FILE', '`name`', '*.txt', 'name?.txt', '{a,b}'].map((operand) => [`cp '${operand}' archive/`, 'Background command']),
  ])('uses a purpose title only for two literal operands: %s', (command, title) => {
    expect(resolveBackgroundTaskName(undefined, command, 'en')).toBe(title);
  });

  it('caps a long purpose title at 40 characters', () => {
    expect(resolveBackgroundTaskName(undefined, `cp ${'a'.repeat(41)} archive/`, 'en'))
      .toBe(`Copy ${'a'.repeat(24)} to archive`);
  });

});
