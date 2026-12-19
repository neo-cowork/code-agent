import { describe, expect, it } from 'vitest';
import { isKnownSafeCommand } from '../../src/host/security/commandSafety';

describe('curl approval', () => {
  it.each([
    ...['o', 'D', 'c', 'd', 'F', 'T', 'X'].flatMap(flag =>
      [`-${flag} FILE`, `-${flag}FILE`, `-${flag}=FILE`, `-sL${flag} FILE`, `-sL${flag}FILE`]),
    '-O', '-sLO', '--remote-name', '--remote-name-all',
    ...['output', 'dump-header', 'cookie-jar', 'trace', 'trace-ascii', 'trace-config',
      'data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode', 'json',
      'form', 'form-string', 'upload-file', 'request'].flatMap(flag => [`--${flag} FILE`, `--${flag}=FILE`]),
    '-L --fail --silent --show-error --output example-org.html',
  ])('requires approval for %s', flags => {
    expect(isKnownSafeCommand(`curl ${flags} https://example.org`, 'posix')).toBe(false);
  });

  it.each(['curl https://example.com', 'curl -sSL https://x'])('allows %s', command => {
    expect(isKnownSafeCommand(command, 'posix')).toBe(true);
  });
});
