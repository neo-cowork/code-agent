import { describe, expect, it } from 'vitest';
import { isDangerousCommand } from '../../../src/renderer/components/PermissionDialog/utils';

const RM_FLAG_FORMS = [
  '-R', '-r', '-f', '-rf', '-fr', '-Rf', '--recursive', '--force', '-r -f', '-- -rf',
];
const RM_OPERANDS = ['x', '/tmp/x', '~/x', ''];
const rmVariants = RM_FLAG_FORMS.flatMap((flags) =>
  RM_OPERANDS.map((operand) => `rm ${flags} ${operand}`.trimEnd()),
);

describe('PermissionDialog isDangerousCommand rm flag variants', () => {
  it.each(rmVariants)('dangerous: %s', (command) => {
    expect(isDangerousCommand(command)).toBe(true);
  });

  it('dangerous: bare rm -rf', () => {
    expect(isDangerousCommand('rm -rf')).toBe(true);
  });

  it.each(['sudo rm a', 'rm --no-preserve-root /', 'rm -r /', 'rm -rf x', 'mkfs.ext4 /dev/sda', 'DROP TABLE t'])(
    'no narrowing: %s',
    (command) => {
      expect(isDangerousCommand(command)).toBe(true);
    },
  );

  it.each(['rm file.txt', 'grep -rn rm', 'docker rm', '', undefined])('not flagged: %s', (command) => {
    expect(isDangerousCommand(command)).toBe(false);
  });
});
